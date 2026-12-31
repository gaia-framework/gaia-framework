import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { inject, injectable } from 'inversify';
import type { ComputerAppService } from '../../../../../shared/application/services/computers/ComputerAppService.js';
import { computerOperationStatus, type Computer, type ComputerLifecycleAction, type ComputerOperation, type ComputerPageOptions } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ComputerRepository } from '../../../domain/ports/repositories/ComputerRepository.js';
import type { ComputerComputeProvider } from '../../../domain/ports/providers/computers/ComputerComputeProvider.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import type { WorkspaceRunRepository } from '../../../domain/ports/repositories/WorkspaceRunRepository.js';
import { ComputerLifecycleError } from '../../../domain/errors/ComputerLifecycleError.js';
import { WorkspaceProfileError } from '../../../domain/errors/WorkspaceProfileError.js';
import { isBuiltInDocker, legacyDockerPlacement, matchesRequestedProfile } from '../../../domain/policies/LocalDockerProfile.js';
import { WorkspaceTypes } from '../../../infrastructure/di/types.js';
import { computerRequestDigest, hostedStartId, HostedComputerPending } from '../../../domain/models/HostedComputerAllocation.js';

@injectable()
export class ComputerAppServiceImpl implements ComputerAppService {
  constructor(
    @inject(WorkspaceTypes.ComputerRepository) private readonly repository: ComputerRepository,
    @inject(WorkspaceTypes.WorkspaceExecutionProfiles) private readonly profiles: WorkspaceExecutionProfiles,
    @inject(WorkspaceTypes.ComputerComputeProvider) private readonly compute: ComputerComputeProvider,
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly runs: WorkspaceRunRepository,
  ) {}

  create(userId: string, input: { name: string; profileId?: string }): Promise<Computer> {
    const profile = this.profiles.resolveAdmission(input.profileId);
    const name = input.name.trim();
    if (!name || name.length > 80 || /\p{Cc}/u.test(name)) {
      throw new ComputerLifecycleError('computer_invalid_request', 'Computer name must contain between 1 and 80 printable characters');
    }
    if (profile.hosted) {
      return this.repository.ensureDefault(this.newComputer(userId, profile.personalOffer?.name ?? 'My Computer', profile, true)).then(computer => this.withHosting(computer));
    }

    return this.repository.create(this.newComputer(userId, name, profile, false)).then(computer => this.withHosting(computer));
  }

  requiresDurableExecution(computer: Computer): boolean {
    const profile = this.profiles.resolvePlacement(computer.placement);
    return Boolean(profile.machine || profile.kubernetes);
  }

  requiresDurableDefaultExecution(): boolean {
    const profile = this.profiles.resolveAdmission();
    return Boolean(profile.machine || profile.kubernetes);
  }

  async preferredComputerId(userId: string, conversationId: string) {
    const preferences = await this.repository.preferences(userId, conversationId);
    return preferences.conversationComputerId ?? preferences.defaultComputerId;
  }

  setPreference(userId: string, computerId: string | null, conversationId?: string) {
    return this.repository.setPreference(userId, computerId, conversationId);
  }

  async inspect(userId: string, id: string): Promise<Computer> {
    const computer = await this.repository.findOwned(id, userId, true);
    if (!computer) throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
    return this.withHosting(computer);
  }

  async list(userId: string, options?: ComputerPageOptions) {
    await this.bindLegacy(userId);
    const page = await this.repository.listOwned(userId, options);
    const profiles = this.profiles.list().filter(profile => profile.enabled);
    const executionProfiles = profiles.filter(profile => !profile.hosted).map(profile => profile.id).sort(compareOrdinalStrings);
    const workspacePools = profiles.flatMap(profile => profile.kubernetes
      ? [{ id: profile.id, resources: this.poolResources(profile.kubernetes) }] : []);
    const hosted = profiles.filter(item => item.hosted);
    const offers = hosted.flatMap(item => item.personalOffer ? [item.personalOffer] : []);
    const profile = hosted.find(item => item.personalOffer?.primary) ?? hosted[0];
    const preferences = await this.repository.preferences(userId, options?.conversationId);

    return { ...page, ...preferences, executionProfiles, ...(offers.length ? { personalProfiles: offers } : {}),
      ...(workspacePools.length ? { workspacePools } : {}),
      computers: page.computers.map(row => this.withHosting(row)),
      ...(profile?.hosted ? { personalProfile: { id: profile.id, location: profile.hosted.location } } : {}) };
  }

  async listWorkspaces(userId: string, id: string, options?: ComputerPageOptions) {
    await this.bindLegacy(userId);
    if (!await this.repository.findOwned(id, userId)) throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
    return this.runs.listForComputer(id, userId, options);
  }

  async resolveForSelection(userId: string, id: string): Promise<Computer> {
    const computer = await this.inspect(userId, id);
    if (computer.hosted && ['stopped', 'starting'].includes(computer.status)) {
      this.profiles.resolveAdmission(computer.placement.profileId);
      return computer;
    }
    return this.resolveForAdmission(userId, id);
  }

  async prepareWorkspace(userId: string, id: string, signal?: AbortSignal, requestingRunId?: string): Promise<Computer> {
    signal?.throwIfAborted();
    const computer = await this.resolveForSelection(userId, id);
    if (!computer.hosted || computer.status === 'ready') return computer;
    if (requestingRunId) {
      await this.repository.requestHostedStart(userId, id, requestingRunId);
    } else if (computer.status === 'stopped') {
      await this.operate(userId, id, 'start', hostedStartId(computer.id, computer.revision));
    }
    while ((await this.inspect(userId, id)).status === 'starting') {
      await delay(1500, undefined, { signal });
    }

    return this.resolveForAdmission(userId, id);
  }

  async resolveForAdmission(userId: string, id?: string, profileId?: string): Promise<Computer> {
    let computer: Computer;
    if (id) {
      computer = await this.inspect(userId, id);
      if (profileId && !matchesRequestedProfile(computer.placement, profileId)) {
        throw new ComputerLifecycleError('computer_conflict', 'Computer placement cannot be overridden');
      }
      this.profiles.resolveAdmission(computer.placement.profileId);
      if (!this.profiles.resolvePlacement(computer.placement).enabled) {
        throw new WorkspaceProfileError('workspace_profile_disabled', 'Workspace profile is disabled for new execution');
      }
    } else {
      const profile = this.profiles.resolveAdmission(profileId);
      const defaultComputer = await this.repository.ensureDefault(this.newComputer(userId, profile.id, profile, true));
      computer = profile.machine ? await this.inspect(userId, defaultComputer.id) : defaultComputer;
      this.profiles.resolvePlacement(computer.placement);
    }
    if (computer.status !== 'ready' || computer.executionAvailability === 'recovery_required') {
      throw new ComputerLifecycleError('computer_conflict', 'Computer is not accepting new workspaces');
    }
    return computer;
  }

  async stopIfIdle(userId: string, id: string, idleBefore: Date): Promise<void> {
    try {
      await this.beginLifecycle(userId, id, 'stop', randomUUID(), idleBefore);
    } catch (error) {
      if (!(error instanceof ComputerLifecycleError && ['computer_conflict', 'computer_has_workspaces', 'computer_not_found'].includes(error.code))) throw error;
    }
  }

  operate(userId: string, id: string, action: ComputerLifecycleAction, operationId: string): Promise<Computer | null> {
    return this.beginLifecycle(userId, id, action, operationId);
  }

  private async beginLifecycle(userId: string, id: string, action: ComputerLifecycleAction, operationId: string, idleBefore?: Date): Promise<Computer | null> {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(operationId)) {
      throw new ComputerLifecycleError('computer_invalid_request', 'Lifecycle operation ID must be a UUID');
    }
    const requestDigest = computerRequestDigest(userId, id, action);
    const candidate = (action === 'delete' || action === 'stop') && await this.repository.findOwned(id, userId);
    const hosted = candidate && this.withHosting(candidate).hosted;
    if (idleBefore && !hosted) return null;
    if (action === 'delete' && hosted) {
      throw new ComputerLifecycleError('computer_conflict', 'Hosted retirement requires confirmed release of retained resources');
    }
    const request = { id: operationId, computerId: id, userId, action, requestDigest };
    const operation = await this.repository.beginOperation(request, hosted && action === 'stop' ? { idleBefore } : undefined);
    if (operation.status === 'succeeded') return action === 'delete' ? null : this.inspect(userId, id);

    const current = await this.repository.findOwned(id, userId, true);
    if (!current) {
      // A concurrent caller can commit this same delete after we observed its pending operation.
      if (action === 'delete' && (await this.repository.beginOperation(request)).status === 'succeeded') return null;
      throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
    }

    const computer = this.withHosting(current);
    if (computer.hosted && (action === 'start' || action === 'stop')) return computer;

    return this.applyOperation(computer, operation);
  }

  async reconcileHostedOperation(operation: ComputerOperation): Promise<void> {
    const computer = await this.inspect(operation.userId, operation.computerId);
    if (computer.hosted && computer.revision === operation.expectedRevision) await this.applyOperation(computer, operation);
  }

  private async applyOperation(computer: Computer, operation: ComputerOperation): Promise<Computer | null> {
    const { action, userId, computerId: id } = operation;
    try {
      this.profiles.resolvePlacement(computer.placement);
      if (action === 'start') await this.compute.ensureReady(computer, operation.id);
      if (action === 'stop' || action === 'delete') await this.compute.stop(computer, operation.id);
      const status = computerOperationStatus(action, 'succeeded');
      const result = await this.repository.finishOperation(operation, status);
      return action === 'delete' ? null : this.withHosting(result);
    } catch (error) {
      if (error instanceof HostedComputerPending) return this.inspect(userId, id);
      await this.repository.failOperation(operation);
      throw error;
    }
  }

  private newComputer(userId: string, name: string, profile: WorkspaceExecutionProfile, isDefault: boolean): Computer {
    const now = new Date();
    const placement = { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider };
    return { id: randomUUID(), userId, name: isDefault && isBuiltInDocker(placement) ? 'Local Docker' : name, placement,
      status: isDefault && !profile.machine ? 'ready' : 'stopped', revision: 0, assignmentGeneration: 0,
      ...(isDefault ? { defaultProfileId: profile.id } : {}), createdAt: now, updatedAt: now };
  }

  private withHosting(computer: Computer): Computer {
    const profile = this.profiles.list().find(item => item.id === computer.placement.profileId && item.revision === computer.placement.profileRevision);
    // A retained built-in default must not hide a hosted offer using the same public ID.
    if (!profile && computer.defaultProfileId && isBuiltInDocker(computer.placement)) {
      return { ...computer, defaultProfileId: legacyDockerPlacement.profileId };
    }
    if (profile?.kubernetes) return { ...computer, resources: this.poolResources(profile.kubernetes) };
    if (!profile?.machine) return computer;
    const resources = profile.personalOffer?.resources ?? {
      workspaceCpuMillis: profile.machine.cpuMillis, workspaceMemoryBytes: profile.machine.memoryBytes,
    };

    return { ...computer, resources, ...(profile.hosted && { hosted: profile.hosted }) };
  }

  private poolResources(policy: NonNullable<WorkspaceExecutionProfile['kubernetes']>) {
    return { workspaceCpuMillis: policy.cpuMillis, workspaceMemoryBytes: policy.memoryBytes, workspaceStorageGiB: policy.storageSizeGiB };
  }

  private async bindLegacy(userId: string): Promise<void> {
    let rows = await this.repository.listUnplaced(userId);
    while (rows.length) {
      const batches = new Map<string, { profile: WorkspaceExecutionProfile; ids: string[] }>();
      for (const row of rows) {
        const placement = row.placement ?? legacyDockerPlacement;
        if (row.runnerProvider !== placement.provider) throw new ComputerLifecycleError('computer_conflict', 'Stored workspace provider differs from its placement');
        const profile = this.profiles.resolvePlacement(placement);
        const key = `${profile.id}:${profile.revision}`;
        const batch = batches.get(key) ?? { profile, ids: [] };
        batch.ids.push(row.id);
        batches.set(key, batch);
      }
      for (const { profile, ids } of batches.values()) {
        const computer = await this.repository.ensureDefault(this.newComputer(userId, profile.id, profile, true));
        await this.repository.bindExisting(computer, ids);
      }
      rows = await this.repository.listUnplaced(userId);
    }
  }
}
