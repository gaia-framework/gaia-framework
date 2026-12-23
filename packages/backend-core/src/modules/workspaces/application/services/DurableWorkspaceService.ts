import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { inject, injectable, optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { localDockerGuiRequested } from '../../domain/policies/LocalDockerProfile.js';
import { workspaceVncPorts } from './workspaceVncPorts.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { WorkspaceCapacityFullError } from '../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import type { JwtService } from '../../../../shared/interfaces/JwtService.js';
import { hasWorkspaceExecutionExpired, type WorkspaceRun } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceRunAppService, WorkspaceRunPage, WorkspaceRunPageOptions } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { WorkspaceLifecycleBusyError } from '../../../../shared/domain/errors/WorkspaceLifecycleBusyError.js';
import type { RunLifecycleLookup } from '../../../../shared/application/services/runs/RunLifecycleLookup.js';
import type { ComputerAppService } from '../../../../shared/application/services/computers/ComputerAppService.js';
import type { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';
import type { DurableWorkspaceRepository, WorkspacePoolRunner } from '../../domain/ports/repositories/DurableWorkspaceRepository.js';
import type { WorkspaceRunnerProviderService, WorkspaceRunnerStartResult, WorkspaceLifecycleContext } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import { WorkspaceTypes } from '../../infrastructure/di/types.js';
import type { WorkspaceGuiCredentialCache } from '../../../../shared/application/services/workspaces/desktop/WorkspaceGuiCredentialCache.js';
import type { WorkspaceLifecycleMetrics } from '../../../../shared/application/services/workspaces/WorkspaceLifecycleMetrics.js';
import { WorkspaceRenewalAuthenticationError } from '../../domain/errors/WorkspaceRenewalAuthenticationError.js';
import { WorkspacePoolRecoveryError, workspacePoolRecoveryReason } from '../../domain/errors/WorkspacePoolRecoveryError.js';
import { WorkspaceCapabilityUnavailableError } from '../../../../shared/domain/errors/WorkspaceCapabilityUnavailableError.js';
import type { WorkspaceRunnerInvocationRouter } from '../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { waitForRoutedSocket } from '../../../../shared/runtime/waitForRoutedSocket.js';
import type { WorkspaceExecutionPlacement } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceExecutionProfiles } from '../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { MachineTypes } from '../../infrastructure/di/machineTypes.js';
import type { MachineWorkspaceControlService } from './machines/MachineWorkspaceControlService.js';
import { machineWorkspaceSpec } from '../../domain/models/machines/MachineCapacityRegistration.js';

type StartWorkspace = Parameters<WorkspaceRunAppService['startRun']>[0];
const LEASE_MS = 120_000;
const privateJournal = (id: string) => 'gaia-workspace-private-' + id;
const needsLocalUpgrade = (run: WorkspaceRun) => run.runnerProvider === 'docker' && run.stateStorageId === 'gaia-workspace-state-' + run.id;

@injectable()
export class DurableWorkspaceService {
  private reconciliationCursor?: string;
  private reconciliationBoundary?: string;

  constructor(
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly runs: WorkspaceRunRepository,
    @inject(WorkspaceTypes.DurableWorkspaceRepository) private readonly durable: DurableWorkspaceRepository,
    @inject(WorkspaceTypes.WorkspaceRunnerProviderService) private readonly provider: WorkspaceRunnerProviderService,
    @inject(SharedTypes.ConfigService) private readonly config: ConfigService,
    @inject(SharedTypes.JwtService) private readonly jwt: JwtService,
    @inject(SharedTypes.RunLifecycleLookup) private readonly runLifecycle: RunLifecycleLookup,
    @inject(SharedTypes.WorkspaceGuiCredentialCache) @optional() private readonly vnc?: WorkspaceGuiCredentialCache,
    @inject(SharedTypes.WorkspaceLifecycleMetrics) @optional() private readonly metrics?: WorkspaceLifecycleMetrics,
    @inject(SharedTypes.WorkspaceRunnerInvocationRouter) @optional() private readonly routing?: WorkspaceRunnerInvocationRouter,
    @inject(WorkspaceTypes.WorkspaceExecutionProfiles) @optional() private readonly profiles?: WorkspaceExecutionProfiles,
    @inject(MachineTypes.ControlService) @optional() private readonly machineControl?: MachineWorkspaceControlService,
    @inject(SharedTypes.ComputerAppService) @optional() private readonly computers?: ComputerAppService,
  ) {}

  async requirePrivateGuiAccess(run: WorkspaceRun): Promise<void> {
    if (!this.machineControl) throw new Error('Private GUI machine authority is unavailable');
    await this.machineControl.requireGuiAccess(run, this.requirePrivateGuiProfile(run));
  }

  async requireHeadlessMachineAccess(run: WorkspaceRun): Promise<void> {
    const profile = this.machineProfile(run.placement);
    if (run.gui !== false || !this.machineControl || !profile?.enabled || profile.provider !== 'docker'
      || profile.capabilities.isolation !== 'dedicated-machine' || profile.capabilities.storageKind !== 'machine-ext4') {
      throw new Error('Current headless machine placement required');
    }
    await this.machineControl.requireRunningAccess(run, profile);
  }

  async requireMachineGuiAccess(run: WorkspaceRun): Promise<void> {
    if (run.gui === true && this.machineProfile(run.placement)) await this.requirePrivateGuiAccess(run);
  }

  async readGuiWaitIdentity(run: WorkspaceRun) {
    if (!this.machineProfile(run.placement)) return undefined;
    if (!this.machineControl) throw new Error('Private GUI machine authority is unavailable');
    return this.machineControl.readGuiWaitIdentity(run,this.requirePrivateGuiProfile(run));
  }

  async verifyStartingGuiTransport(run: WorkspaceRun): Promise<boolean> {
    if (!run.parentRunId || !run.conversationId || !this.durable.verifyStartingGuiTransport) return false;
    let spec: ReturnType<typeof machineWorkspaceSpec>;
    try { spec = machineWorkspaceSpec(this.requirePrivateGuiProfile(run)); }
    catch { return false; }
    if (run.runnerImage !== spec.supervisorImage) return false;
    const parent = await this.runLifecycle.getRunState(run.parentRunId, run.userId);
    if (parent?.status !== 'running' || parent.cancelRequestedAt
      || parent.conversationId !== run.conversationId) return false;
    if (!await this.durable.verifyStartingGuiTransport(run, spec)) return false;
    const current = await this.runLifecycle.getRunState(run.parentRunId, run.userId);

    return current?.status === 'running' && !current.cancelRequestedAt
      && current.conversationId === run.conversationId;
  }

  async start(args: StartWorkspace, placement?: WorkspaceExecutionPlacement): Promise<{ run: WorkspaceRun; vncPassword?: string; vncHostPort?: string }> {
    this.assertEnabled();
    if (!args.parentRunId || !args.conversationId) {
      throw new Error('Durable workspaces require an owning Run and conversation');
    }
    await this.requireControllingRun(args.parentRunId, args.userId, args.conversationId);
    const machine = this.machineProfile(placement);
    const requestedGui = args.requiresGui ?? args.runnerImage.includes('gui');
    const pool = args.runnerProvider === 'kubernetes';
    if (pool && args.requiresGui) throw new WorkspaceCapabilityUnavailableError('gui');
    const gui = !pool && (machine ? machineWorkspaceSpec(machine, requestedGui).gui : localDockerGuiRequested(args));
    if (machine && requestedGui && !gui) throw new Error('Machine profile does not support GUI workspaces');
    const legacyVnc = gui && !machine;
    if (legacyVnc && (args.runnerProvider !== 'docker' || !this.vnc)) {
      throw new Error('Durable GUI workspaces require Docker and a VNC credential cache');
    }
    if (!this.provider.resolveImage || !this.provider.prepareStorage) {
      throw new Error('Workspace adapter does not support durable storage');
    }

    args.abortSignal?.throwIfAborted();
    const id = randomUUID();
    const runnerImage = await this.provider.resolveImage(args.runnerImage, placement ?? { provider: args.runnerProvider }, gui);
    const metadata = { ...args.metadata };
    delete metadata.guiActivityVersion;
    const run = await this.runs.create({
      id,
      userId: args.userId,
      parentRunId: args.parentRunId,
      conversationId: args.conversationId,
      status: 'starting',
      runnerImage,
      runnerProvider: args.runnerProvider,
      ...(placement ? { placement } : {}),
      ...(args.computerId ? { computerId: args.computerId } : {}),
      durable: true,
      generation: 0,
      storageId: `gaia-workspace-${id}`,
      stateStorageId: machine || pool ? `gaia-workspace-state-${id}` : privateJournal(id),
      metadata: {
        ...metadata,
        filesystemCapabilities: this.filesystemCapabilities(placement),
      },
      expiresAt: args.expiresAt,
      maxDurationMs: args.maxDurationMs,
      idleTimeoutMs: args.idleTimeoutMs,
      lastActivityAt: new Date(),
      gui,
    });

    await this.withLease(run, async (owner, signal) => {
      try {
        if (run.runnerProvider !== 'kubernetes') {
          await this.provider.prepareStorage!(this.storage(run), run.placement ?? { provider: run.runnerProvider }, this.context(run, owner, signal));
        }
        await this.launch(run, owner, signal);
      } catch (error) {
        await this.durable.update(run.id, owner, { status: 'retained', renewalTokenHash: null });
        throw error;
      }
    }, args.abortSignal);

    const started = await this.requireOwned(id, args.userId);
    return { run: started, vncPassword: legacyVnc ? await this.vnc?.get(id) : undefined, vncHostPort: started.vncHostPort };
  }

  async retain(run: WorkspaceRun, error?: string): Promise<void> {
    if (['retained', 'deleting', 'deleted'].includes(run.status)) return;

    await this.withLease(run, async (owner, signal) => {
      await this.retainUnderLease(run, owner, signal, error);
    });
  }

  /** An explicit finish may wait behind an observation. Only acquisition is retried, before any stop is sent. */
  async finish(run: WorkspaceRun, error?: string, signal?: AbortSignal): Promise<void> {
    if (['retained', 'deleting', 'deleted'].includes(run.status)) return;
    const owner = randomUUID(), deadline = performance.now() + LEASE_MS;
    const generation = run.generation ?? 0;
    signal?.throwIfAborted();
    while (!await this.durable.acquire(run.id, generation, owner, LEASE_MS)) {
      const current = await this.runs.findById(run.id);
      if (current?.status === 'retained' && current.parentRunId === run.parentRunId
        && current.generation === generation + 1 && !current.runnerId) return;
      if (!current || current.generation !== generation || current.parentRunId !== run.parentRunId || performance.now() >= deadline) {
        throw new WorkspaceLifecycleBusyError();
      }
      await delay(250, undefined, { signal });
    }
    await this.withAcquiredLease(run, owner, async (leaseOwner, leaseSignal) => {
      const current = await this.requireOwned(run.id, run.userId);
      if (current.generation !== generation || current.parentRunId !== run.parentRunId) throw new WorkspaceLifecycleBusyError();
      await this.retainUnderLease(current, leaseOwner, leaseSignal, error);
    }, signal);
  }

  private async retainUnderLease(run: WorkspaceRun, owner: string, signal: AbortSignal, error?: string): Promise<void> {
    // The lease advances to fence the writer. Persist the retiring pair's name
    // so a retry can find its volumes even after both containers disappeared.
    const candidateName = run.runnerId && run.runnerProvider === 'docker' && run.stateStorageId === privateJournal(run.id)
      && run.generation ? `gaia-workspace-${run.id}-${run.generation}` : undefined;
    // Revoke credentials before stopping compute. A failed stop is retried by reconciliation.
    await this.durable.update(run.id, owner, {
      renewalTokenHash: null,
      generation: (run.generation ?? 0) + 1,
      runnerId: candidateName ?? run.runnerId ?? null,
      status: 'retained',
      lastError: error ?? null,
      finishedAt: new Date(),
    });
    signal.throwIfAborted();
    if (run.runnerId) await this.provider.stopWorkspace(run.runnerId, run.placement ?? { provider: run.runnerProvider },
      this.context(run, owner, signal, (run.generation ?? 0) + 1), candidateName);
    await this.assertLease(run.id, owner, signal);
    if (run.gui) await this.vnc?.delete(run.id);
    await this.durable.update(run.id, owner, { runnerId: null });
  }

  async renewCredentials(runId: string, token: string, generation: number) {
    if (!Number.isSafeInteger(generation) || generation < 1 || !/^[a-f0-9]{64}$/.test(token)) {
      throw new WorkspaceRenewalAuthenticationError();
    }
    if (!await this.durable.verifyCredential(runId, generation, this.hashToken(token))) {
      throw new WorkspaceRenewalAuthenticationError();
    }

    const run = await this.runs.findById(runId);
    if (!run || run.generation !== generation || this.hasExpired(run) ||
        (needsLocalUpgrade(run) && !this.machineProfile(run.placement))) throw new WorkspaceRenewalAuthenticationError();
    if (run.gui) {
      const password = await this.vnc?.get(run.id);
      if (password) await this.vnc?.set(run.id, password, this.vncTtlSeconds());
    }

    const credential = this.accessCredential(run, generation);
    this.metrics?.incrementCounter('workspace.credential.renewals', 1, { provider: run.runnerProvider });

    return credential;
  }

  async list(userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRun[]> {
    return (await this.listPage(userId, options)).workspaces;
  }

  async listPage(userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRunPage> {
    return this.durable.findCandidates({ ...options, userId });
  }

  async delete(runId: string, userId: string): Promise<void> {
    const run = await this.requireOwned(runId, userId);
    if (run.status === 'deleted') return;
    if (!['retained', 'deleting'].includes(run.status)) throw new Error('Stop the workspace before deleting its files');
    if (!this.provider.deleteStorage) throw new Error('Workspace storage deletion is unsupported');

    await this.withLease(run, async (owner, signal) => {
      // A deletion may outlive a worker lease. Persist intent so no later owner can attach its storage.
      await this.durable.update(run.id, owner, { status: 'deleting', renewalTokenHash: null });
      if (run.runnerId) await this.provider.stopWorkspace(run.runnerId, run.placement ?? { provider: run.runnerProvider }, this.context(run, owner, signal));
      await this.assertLease(run.id, owner, signal);
      await this.provider.deleteStorage!(this.storage(run), run.placement ?? { provider: run.runnerProvider }, this.context(run, owner, signal));
      await this.assertLease(run.id, owner, signal);
      await this.durable.update(run.id, owner, { status: 'deleted', runnerId: null, renewalTokenHash: null });
    });
  }

  async attach(userId: string, conversationId: string, parentRunId: string, ids: string[], signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.requireControllingRun(parentRunId, userId, conversationId);
    const runs = await Promise.all([...new Set(ids)].map(id => this.requireOwned(id, userId)));
    const selected = await this.runLifecycle.getWorkspaceComputerId?.(parentRunId, userId);
    const wake = new Set<string>();
    for (const run of runs) {
      const computerId = this.checkAttachment(run, conversationId, parentRunId, selected);
      if (computerId) wake.add(computerId);
    }
    // Validate the complete owner/conversation selection before requesting paid capacity.
    for (const computerId of wake) {
      if (!this.computers?.prepareWorkspace) throw new Error('Hosted Computer preparation is unavailable');
      await this.computers.prepareWorkspace(userId, computerId, signal, parentRunId);
    }

    // Partial attachments belong to the Run: recovery adopts them, and only a
    // fenced terminal Run transition releases them through onRunTerminal.
    for (const run of runs) {
      if (run.status === 'running') {
        await this.adoptRunning(run, userId, parentRunId, signal);
      } else {
        await this.attachOne(run, userId, parentRunId, signal);
      }
    }
  }

  /** Validate this attachment and identify any hosted Computer that needs to wake. */
  private checkAttachment(run: WorkspaceRun, conversationId: string, parentRunId: string, selected?: string): string | undefined {
    if (run.conversationId !== conversationId) throw new Error('Workspace does not belong to this conversation');
    if (run.runnerProvider === 'kubernetes' && selected && selected !== run.computerId) {
      throw new Error('Retained workspace Computer differs from the selected Computer');
    }
    if (run.parentRunId === parentRunId) {
      if (run.status === 'running') {
        if (needsLocalUpgrade(run) && !this.machineProfile(run.placement)) throw new Error('Retain the previous Docker workspace before reconnecting');
        return;
      }
      if (run.status === 'queued' || run.status === 'starting') throw new WorkspaceLifecycleBusyError('Workspace executor is not ready');
    }
    if (run.status !== 'retained') throw new Error('Workspace is already controlled by another Run');
    if (this.hasExpired(run)) throw new Error('Workspace execution deadline has expired');
    if (!run.placement || !this.profiles?.resolvePlacement(run.placement).hosted) return;
    if (!run.computerId || (selected && selected !== run.computerId)) throw new Error('Retained workspace Computer differs from the selected Computer');

    return run.computerId;
  }

  private async adoptRunning(run: WorkspaceRun, userId: string, parentRunId: string, signal?: AbortSignal): Promise<void> {
    // Idempotent adoption must wait for any previous owner's in-flight lifecycle write.
    await this.withLease(run, async (owner, leaseSignal) => {
      const current = await this.requireOwned(run.id, userId);
      if (current.parentRunId !== parentRunId || current.conversationId !== run.conversationId) {
        throw new Error('Workspace is already controlled by another Run');
      }
      if (current.status !== 'running') throw new WorkspaceLifecycleBusyError('Workspace executor is not ready');
      if (this.hasExpired(current)) throw new Error('Workspace execution deadline has expired');
      await this.assertLease(run.id, owner, leaseSignal);
    }, signal);
  }

  private async attachOne(run: WorkspaceRun, userId: string, parentRunId: string, signal?: AbortSignal): Promise<void> {
    this.assertEnabled();
    if (this.hasExpired(run)) throw new Error('Workspace execution deadline has expired');

    await this.withLease(run, async (owner, signal) => {
      const current = await this.requireOwned(run.id, userId);
      if (current.status !== 'retained') throw new Error('Workspace is already controlled by another Run');
      if (current.runnerId) await this.provider.stopWorkspace(current.runnerId, current.placement ?? { provider: current.runnerProvider }, this.context(current, owner, signal));
      await this.assertLease(run.id, owner, signal);

      const prepared = await this.upgradeRetainedWorkspace(current, owner, signal);
      await this.durable.update(run.id, owner, { parentRunId, status: 'starting', finishedAt: null,
        ...(current.runnerProvider === 'kubernetes' && current.runnerId ? { runnerId: null } : {}) });
      if (await this.launch({ ...prepared, parentRunId }, owner, signal) === 'queued') {
        throw new WorkspaceLifecycleBusyError('Waiting for Kubernetes workspace capacity');
      }
    }, signal);
  }

  private async upgradeRetainedWorkspace(run: WorkspaceRun, owner: string, signal: AbortSignal): Promise<WorkspaceRun> {
    if (!needsLocalUpgrade(run) || this.machineProfile(run.placement)) return run;
    if (!this.provider.prepareLocalUpgrade || !this.durable.upgradeLocalStorage || run.storageId !== 'gaia-workspace-' + run.id) {
      throw new Error('Cannot safely upgrade the original local Docker storage');
    }
    // The old writer has stopped. Fence its authority before reading any retained state.
    await this.durable.update(run.id, owner, { runnerId: null, renewalTokenHash: null });
    const stateStorageId = privateJournal(run.id);
    const image = run.gui ? this.config.getOptionalString('workspace-executor.guiImage') ?? 'gaia-workspace-executor-gui:latest'
      : this.config.getOptionalString('workspace-executor.image') ?? 'gaia-workspace-executor:latest';
    const runnerImage = await this.provider.prepareLocalUpgrade({
      runId: run.id, storage: this.storage(run), privateState: stateStorageId, image, gui: !!run.gui,
    }, run.placement ?? { provider: run.runnerProvider }, signal);
    await this.assertLease(run.id, owner, signal);
    await this.durable.upgradeLocalStorage(run, owner, runnerImage, stateStorageId);
    return { ...run, runnerId: undefined, runnerImage, stateStorageId };
  }

  async onRunTerminal(parentRunId: string, userId: string): Promise<void> {
    const runs = await this.runs.findByParentRunId(parentRunId, userId);
    for (const run of runs.filter(candidate => candidate.durable)) {
      await this.retain(run);
    }
  }

  async reconcile(abortSignal?: AbortSignal): Promise<void> {
    if (!(this.config.getOptionalBoolean('workspace-executor.durable.enabled') ?? false)) return;

    let failures = 0;
    if (this.metrics) {
      this.metrics.setGauge('workspace.storage.retained_workspaces', await this.durable.countRetained());
    }
    if (!this.reconciliationCursor) this.reconciliationBoundary = await this.durable.findReconciliationBoundary();
    if (!this.reconciliationBoundary) return;
    const page = await this.durable.findCandidates({
      cursor: this.reconciliationCursor, createdThroughWorkspaceId: this.reconciliationBoundary, reconciliationOnly: true,
    });
    for (const run of page.workspaces) {
      abortSignal?.throwIfAborted();
      try {
        await this.reconcileOne(run, abortSignal);
      } catch {
        failures += 1;
        this.metrics?.incrementCounter('workspace.recovery.failures', 1, { provider: run.runnerProvider });
      }
    }
    // Progress despite individual failures so a broken workspace cannot starve later pages.
    this.reconciliationCursor = page.nextCursor;
    if (failures > 0) throw new Error(`${failures} workspace lifecycle operations require a later reconciliation attempt`);
  }

  async requireOwned(runId: string, userId: string): Promise<WorkspaceRun> {
    const run = await this.runs.findById(runId);
    if (!run?.durable || run.userId !== userId) throw new Error('Workspace run not found');

    return run;
  }

  private async reconcileOne(run: WorkspaceRun, signal?: AbortSignal): Promise<void> {
    if (run.status === 'deleting') {
      await this.delete(run.id, run.userId);
      return;
    }
    const parent = run.parentRunId ? await this.runLifecycle.getRunState(run.parentRunId, run.userId) : null;
    if ((!parent || !['queued', 'running'].includes(parent.status)) && run.status !== 'retained') {
      await this.retain(run);
      return;
    }
    if (this.hasExpired(run) && run.status !== 'retained') {
      await this.retain(run, 'Workspace execution deadline reached');
      return;
    }
    if (run.status === 'retained') {
      if (run.runnerId) {
        await this.withLease(run, async (owner, leaseSignal) => {
          await this.provider.stopWorkspace(run.runnerId!, run.placement ?? { provider: run.runnerProvider }, this.context(run, owner, leaseSignal));
          await this.assertLease(run.id, owner, leaseSignal);
          await this.durable.update(run.id, owner, { runnerId: null });
        }, signal);
      }
      return;
    }
    if (!['queued', 'starting', 'running'].includes(run.status)) return;
    if (!this.provider.isWorkspaceRunning && !this.provider.inspectWorkspaceState) return;

    await this.withLease(run, async (owner, leaseSignal) => {
      await this.reconcileCompute(run.id, owner, leaseSignal);
    }, signal);
  }

  private async reconcileCompute(runId: string, owner: string, signal: AbortSignal): Promise<void> {
    const current = await this.runs.findById(runId);
    if (!current || !['queued', 'starting', 'running'].includes(current.status)) return;
    if (needsLocalUpgrade(current) && !this.machineProfile(current.placement)) {
      // Never replay an interrupted unisolated generation under new credentials.
      await this.retainUnderLease(current, owner, signal, 'Previous Docker executor stopped for upgrade. Reattach to continue.');
      return;
    }
    if (await this.retainIfInactive(current, owner, signal)) return;

    // A worker may exit after reserving a slot but before publishing a runner ID.
    // Resume admission under the original ticket so later waiters keep their place.
    if (current.runnerProvider === 'kubernetes' && !current.runnerId &&
        (current.status === 'queued' || current.status === 'starting')) {
      await this.launch(current, owner, signal, 'queued');
      return;
    }

    // Queued candidates have revoked credentials, including when their stop failed.
    const state = current.status === 'queued' ? 'stopped' : await this.inspectCompute(current, owner, signal);
    if (state === 'running') {
      if (current.status === 'starting' && this.routing && !await this.routing.isConnected(runId)) {
        await this.reconcilePendingStartup(current, owner, signal);
        return;
      }
      await this.durable.update(runId, owner, { status: 'running',
        ...(workspacePoolRecoveryReason(current.lastError) && { lastError: null }) });
      return;
    }
    if (state === 'starting') {
      await this.reconcilePendingStartup(current, owner, signal);
      return;
    }

    await this.replaceCompute(current, owner, signal);
  }

  private async inspectCompute(run: WorkspaceRun, owner: string, signal: AbortSignal): Promise<'starting' | 'running' | 'stopped'> {
    if (!run.runnerId) return 'stopped';
    const selection = run.placement ?? { provider: run.runnerProvider };
    const context = this.context(run, owner, signal);
    if (this.provider.inspectWorkspaceState) return this.provider.inspectWorkspaceState(run.runnerId, selection, context);
    return await this.provider.isWorkspaceRunning!(run.runnerId, selection, context) ? 'running' : 'stopped';
  }

  private async reconcilePendingStartup(run: WorkspaceRun, owner: string, signal: AbortSignal): Promise<void> {
    // A transient unknown state must not apply the startup timer to already active compute.
    if (run.status === 'running') return;
    const timeout = this.config.getOptionalNumber('workspace-executor.durable.startupTimeoutMs') ?? 600_000;
    const attemptStartedAt = run.lastActivityAt ?? run.createdAt;
    if (attemptStartedAt.getTime() + timeout > Date.now()) return;

    await this.durable.update(run.id, owner, {
      status: 'queued', renewalTokenHash: null, lastError: 'Workspace executor startup timed out',
    });
    if (run.runnerId) await this.provider.stopWorkspace(run.runnerId, run.placement ?? { provider: run.runnerProvider }, this.context(run, owner, signal));
    await this.assertLease(run.id, owner, signal);
    await this.durable.update(run.id, owner, { runnerId: null });
  }

  private async replaceCompute(run: WorkspaceRun, owner: string, signal: AbortSignal): Promise<void> {
    await this.durable.update(run.id, owner, { status: 'queued', renewalTokenHash: null });
    if (run.runnerId) await this.provider.stopWorkspace(run.runnerId, run.placement ?? { provider: run.runnerProvider }, this.context(run, owner, signal));
    await this.assertLease(run.id, owner, signal);
    if (await this.retainIfInactive(run, owner, signal)) return;

    await this.durable.update(run.id, owner, { status: 'starting', runnerId: null });
    await this.launch(run, owner, signal, 'queued');
    this.metrics?.incrementCounter('workspace.executor.replacements', 1, { provider: run.runnerProvider });
  }

  private async retainIfInactive(run: WorkspaceRun, owner: string, signal: AbortSignal): Promise<boolean> {
    const parent = run.parentRunId ? await this.runLifecycle.getRunState(run.parentRunId, run.userId) : null;
    const expired = this.hasExpired(run);
    if (parent && ['queued', 'running'].includes(parent.status) && !expired &&
      !(run.runnerProvider === 'kubernetes' && parent.cancelRequestedAt)) return false;

    await this.retainUnderLease(run, owner, signal, expired ? 'Workspace execution deadline reached' : undefined);
    return true;
  }

  private async launch(
    run: WorkspaceRun, owner: string, abortSignal: AbortSignal, failureStatus: 'queued' | 'retained' = 'retained',
  ): Promise<'queued' | 'running' | 'retained'> {
    const machine = this.machineProfile(run.placement);
    if (machine && Boolean(run.gui) !== machineWorkspaceSpec(machine, Boolean(run.gui)).gui) throw new Error('Retained machine GUI policy conflicts');
    const legacyVnc = run.gui === true && !machine;
    const generation = (run.generation ?? 0) + 1;
    const refreshToken = randomBytes(32).toString('hex');
    const candidateId = `${run.runnerProvider === 'docker' ? 'gaia-workspace' : 'workspace'}-${run.id}-${generation}`;
    const candidate = { runnerId: candidateId, renewalTokenHash: this.hashToken(refreshToken) };
    const admission = await this.issueRunnerGeneration(run, owner, abortSignal, generation, candidate);
    if (admission !== 'issued') return admission;
    const launching = { ...run, generation, runnerId: candidateId };
    const cancellation = run.runnerProvider === 'kubernetes' ? new AbortController() : undefined;
    const startupSignal = cancellation ? AbortSignal.any([abortSignal, cancellation.signal]) : abortSignal;
    let unsubscribe: (() => void) | undefined;

    try {
      if (cancellation && run.parentRunId) {
        unsubscribe = await this.runLifecycle.subscribeCancellation?.(run.parentRunId, () => cancellation.abort());
      }
      // The previous generation must lose its route before a new registration can
      // establish readiness. Its credentials were revoked by the generation update.
      await this.routing?.close({ targetId: run.id, code: 1012, reason: 'workspace_generation_changed', timeoutMs: 5_000 });
      if (run.runnerProvider === 'kubernetes' &&
          await this.retainIfInactive(launching, owner, abortSignal)) return 'retained';
      const result = await this.startRunner(launching, owner, startupSignal, refreshToken, legacyVnc);
      launching.runnerId = result.runnerId || candidateId;
      return await this.confirmRunnerStarted(launching, result, Boolean(machine), owner, startupSignal, abortSignal);
    } catch (error) {
      if (cancellation?.signal.aborted && !abortSignal.aborted &&
          await this.retainIfInactive(launching, owner, abortSignal)) return 'retained';
      await this.recordLaunchFailure(error, run, owner, launching.runnerId, failureStatus);
      throw error;
    } finally {
      unsubscribe?.();
    }
  }

  private async issueRunnerGeneration(run: WorkspaceRun, owner: string, signal: AbortSignal, generation: number,
    candidate: WorkspacePoolRunner): Promise<'queued' | 'retained' | 'issued'> {
    if (run.runnerProvider === 'kubernetes') return this.issuePooledWorkspace(run, owner, signal, candidate);
    await this.durable.update(run.id, owner, { generation, ...candidate, lastActivityAt: new Date() });
    return 'issued';
  }

  private async startRunner(run: WorkspaceRun & { generation: number }, owner: string, signal: AbortSignal,
    refreshToken: string, legacyVnc: boolean): Promise<WorkspaceRunnerStartResult> {
    const credential = this.accessCredential(run, run.generation);
    const vncPassword = legacyVnc ? randomBytes(12).toString('base64url') : undefined;
    if (vncPassword) await this.vnc?.set(run.id, vncPassword, this.vncTtlSeconds());
    return this.provider.startWorkspace({
      runId: run.id,
      runnerImage: run.runnerImage,
      runnerProvider: run.runnerProvider,
      placement: run.placement,
      lifecycle: this.context(run, owner, signal),
      storage: this.storage(run),
      abortSignal: signal,
      ports: legacyVnc ? workspaceVncPorts(this.config) : undefined,
      env: {
        RUN_ID: run.id,
        RUN_TOKEN: credential.runToken,
        RUN_GENERATION: String(run.generation),
        RUN_REFRESH_TOKEN: refreshToken,
        RUN_TOKEN_EXPIRES_AT: credential.expiresAt,
        WORKSPACE_DIR: '/workspace',
        WORKSPACE_STATE_DIR: '/workspace-state',
        ...(run.runnerProvider === 'docker' && run.stateStorageId === privateJournal(run.id) && {
          GAIA_LOCAL_ARTIFACT_TOTAL_BYTES: String(this.config.getOptionalNumber('workspace-executor.artifacts.maxTotalBytes') ?? 262_144_000),
        }),
        RUNNING_IN_DOCKER: 'true',
        BACKEND_HTTP_URL: this.config.getString('workspace-executor.callbackHttpUrl'),
        BACKEND_WS_URL: this.config.getString('workspace-executor.callbackWebSocketUrl'),
        ...(vncPassword ? { VNC_PASSWORD: vncPassword } : {}),
      },
    });
  }

  private async confirmRunnerStarted(run: WorkspaceRun & { runnerId: string }, result: WorkspaceRunnerStartResult,
    machine: boolean, owner: string, startupSignal: AbortSignal, leaseSignal: AbortSignal): Promise<'retained' | 'running'> {
    startupSignal.throwIfAborted();
    if (result.status !== 'running') throw new Error('Workspace executor did not start');
    if (machine && result.vncHostPort != null) throw new Error('Machine workspace cannot expose VNC');
    if (this.routing) await waitForRoutedSocket(this.routing, run.id, 30_000, startupSignal);
    await this.assertLease(run.id, owner, leaseSignal);
    if (await this.retainIfInactive(run, owner, leaseSignal)) return 'retained';
    await this.durable.update(run.id, owner, {
      status: 'running', runnerId: run.runnerId, startedAt: run.startedAt ?? new Date(), finishedAt: null, lastError: null,
      vncHostPort: result.vncHostPort ?? null,
    });

    return 'running';
  }

  /** Reserve capacity before creating a PVC, publishing callback authority or issuing a runner generation. */
  private async issuePooledWorkspace(run: WorkspaceRun, owner: string, signal: AbortSignal,
    candidate: WorkspacePoolRunner): Promise<'queued' | 'retained' | 'issued'> {
    signal.throwIfAborted();
    const profile = run.placement && this.profiles?.resolvePlacement(run.placement);
    if (!run.placement || !profile?.enabled || !profile.kubernetes?.admission ||
        !this.durable.admitToPool || !this.durable.confirmPoolStorage || !this.durable.issuePoolRunner || !this.provider.prepareStorage) {
      throw new Error('Workspace pool admission is unavailable');
    }
    const { apiServer, namespace, admission } = profile.kubernetes;
    const maxActive = admission.maxActive ?? await this.provider.poolPodLimit?.(run.placement);
    if (typeof maxActive !== 'number' || !Number.isSafeInteger(maxActive) || maxActive < 0) {
      throw new Error('Workspace pool quota is unavailable');
    }
    const poolId = createHash('sha256').update(JSON.stringify([new URL(apiServer).origin, namespace])).digest('hex');
    const request = { poolId, workspaceId: run.id, userId: run.userId, leaseOwner: owner,
      currentGeneration: run.generation ?? 0, limits: { ...admission, maxActive } };
    const decision = await this.durable.admitToPool(request);
    if (decision.state === 'waiting') return 'queued';
    if (decision.state === 'retained') return 'retained';
    if (decision.state === 'held_capacity') throw new WorkspaceCapacityFullError(true);
    if (decision.state === 'full') {
      await this.durable.update(run.id, owner, { status: 'retained', lastError: 'The Kubernetes workspace queue is full' });
      throw new WorkspaceCapacityFullError();
    }
    if (decision.prepareStorage) {
      await this.provider.prepareStorage(this.storage(run), run.placement, this.context(run, owner, signal));
      await this.durable.confirmPoolStorage(request);
    }
    signal.throwIfAborted();

    return await this.durable.issuePoolRunner(request, candidate) ? 'issued' : 'retained';
  }

  private async recordLaunchFailure(error: unknown, run: WorkspaceRun, owner: string, runnerId: string,
    failureStatus: 'queued' | 'retained'): Promise<void> {
    if (error instanceof WorkspaceCapacityFullError) {
      // No runner was admitted. Clear this lease's candidate without issuing a stop for it.
      await this.durable.update(run.id, owner, {
        status: failureStatus, runnerId: null, renewalTokenHash: null, lastError: error.message,
      });
      return;
    }
    await this.cleanupFailedLaunch(run, owner, runnerId, failureStatus).catch(() => undefined);
  }

  private async cleanupFailedLaunch(
    run: WorkspaceRun, owner: string, runnerId: string, failureStatus: 'queued' | 'retained',
  ): Promise<void> {
    // Caller cancellation may request cleanup, but only the current lifecycle owner
    // can revoke or stop a candidate that a replacement owner may already have adopted.
    if (!await this.durable.renew(run.id, owner, LEASE_MS)) return;
    const current = await this.runs.findById(run.id);
    // Retention during startup may already have recorded the retiring pair.
    const pendingRunner = current?.status === 'retained' ? current.runnerId ?? runnerId : runnerId;
    await this.durable.update(run.id, owner, {
      status: current?.status === 'retained' ? 'retained' : failureStatus,
      runnerId: pendingRunner, renewalTokenHash: null, lastError: 'Workspace executor startup requires recovery',
    });
    if (!await this.durable.renew(run.id, owner, LEASE_MS)) return;
    if (!current) return;
    await this.provider.stopWorkspace(pendingRunner, run.placement ?? { provider: run.runnerProvider }, this.context(current, owner))
      .then(() => this.durable.update(run.id, owner, { runnerId: null }))
      .catch(() => undefined);
    if (!await this.durable.renew(run.id, owner, LEASE_MS)) return;
    if (run.gui) await this.vnc?.delete(run.id);
  }

  private accessCredential(run: WorkspaceRun, generation: number) {
    const seconds = this.config.getOptionalNumber('workspace-executor.durable.accessTokenSeconds') ?? 3600;
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + seconds;
    const secret = this.config.getOptionalString('workspace-executor.jwtSecret');
    if (!secret) throw new Error('Workspace token signing is not configured');

    const runToken = this.jwt.sign({ scope: 'runner', ownerId: run.userId, generation, protocol: 2, iat: issuedAt, exp: expiresAt,
      ...(run.runnerProvider === 'docker' && run.stateStorageId === privateJournal(run.id) && { localSupervisor: true }) }, secret, {
      algorithm: 'HS256', subject: run.id, audience: 'gaia-runner-ws', issuer: 'gaia-backend',
    });

    return { runToken, expiresAt: new Date(expiresAt * 1000).toISOString(), generation };
  }

  private async withLease<T>(
    run: WorkspaceRun,
    operation: (owner: string, signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const owner = randomUUID();
    if (!await this.durable.acquire(run.id, run.generation ?? 0, owner, LEASE_MS)) {
      throw new WorkspaceLifecycleBusyError();
    }
    return this.withAcquiredLease(run, owner, operation, signal);
  }

  private async withAcquiredLease<T>(run: WorkspaceRun, owner: string,
    operation: (owner: string, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let renewing: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (renewing) return;
      renewing = this.durable.renew(run.id, owner, LEASE_MS).then(renewed => {
        if (!renewed) controller.abort(new Error('Workspace lifecycle lease was lost'));
      }).catch(() => controller.abort(new Error('Workspace lifecycle lease renewal failed')))
        .finally(() => { renewing = undefined; });
    }, LEASE_MS / 3);
    timer.unref();

    try {
      combined.throwIfAborted();
      return await operation(owner, combined);
    } catch (error) {
      if (run.runnerProvider === 'kubernetes' && error instanceof WorkspacePoolRecoveryError && !combined.aborted) {
        // Report only a known provider condition. Keep the original candidate, generation,
        // claim and admission slot until a later authenticated observation proves the outcome.
        const current = await this.runs.findById(run.id);
        if (current?.lastError !== error.publicMessage) {
          await this.durable.update(run.id, owner, { lastError: error.publicMessage });
        }
      }
      throw error;
    } finally {
      clearInterval(timer);
      await renewing;
      await this.durable.release(run.id, owner);
    }
  }

  private async assertLease(runId: string, owner: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (!await this.durable.renew(runId, owner, LEASE_MS)) {
      throw new Error('Workspace lifecycle lease was lost');
    }
    signal.throwIfAborted();
  }

  private assertEnabled(): void {
    if (!(this.config.getOptionalBoolean('workspace-executor.enabled') ?? false)) {
      throw new Error('Workspace execution is disabled');
    }
    if (!(this.config.getOptionalBoolean('workspace-executor.durable.enabled') ?? false)) {
      throw new Error('Durable workspace execution is disabled');
    }
  }

  private storage(run: WorkspaceRun) {
    if (!run.storageId || !run.stateStorageId) throw new Error('Workspace storage identity is missing');

    return { workspace: run.storageId, state: run.stateStorageId };
  }

  private filesystemCapabilities(placement?: WorkspaceExecutionPlacement) {
    const capabilities = placement ? this.profiles?.resolvePlacement(placement).capabilities : undefined;
    return {
      storage: capabilities?.storageKind ?? 'docker-volume',
      symbolicLinks: capabilities?.symbolicLinks ?? true,
      requiresRootImage: false,
      limitations: [],
    };
  }

  private context(run: WorkspaceRun, owner: string, abortSignal?: AbortSignal, generation = run.generation ?? 0): WorkspaceLifecycleContext {
    return { lease: { workspaceId: run.id, owner, generation }, abortSignal };
  }

  private hasExpired(run: WorkspaceRun): boolean {
    return hasWorkspaceExecutionExpired(run);
  }

  private async requireControllingRun(runId: string, userId: string, conversationId: string): Promise<void> {
    const parent = await this.runLifecycle.getRunState(runId, userId);
    if (parent?.conversationId !== conversationId || !['queued', 'running'].includes(parent.status)) {
      throw new Error('Workspace requires an active Run in the same conversation');
    }
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private machineProfile(placement?: WorkspaceExecutionPlacement) {
    if (!placement) return undefined;
    if (!this.profiles) throw new Error('Workspace execution profiles are unavailable');
    const profile = this.profiles.resolvePlacement(placement);
    if (profile.machine && profile.capabilities.gui !== (profile.machine.guiProfile === 'gui-v1')) {
      throw new Error('Machine GUI policy conflicts');
    }

    return profile.machine ? profile : undefined;
  }

  requiresPrivateGuiTransport(run: WorkspaceRun): boolean {
    return run.durable === true && run.gui === true && !!this.machineProfile(run.placement);
  }

  classifyGuiDelivery(run: WorkspaceRun): 'private' | 'legacy' {
    if (!run.durable || run.gui !== true || run.runnerProvider !== 'docker') throw new Error('GUI workspace required');
    const profile = run.placement && this.profiles?.resolvePlacement(run.placement);
    if (profile?.machine) {
      this.requirePrivateGuiProfile(run);
      return 'private';
    }
    if ((run.placement && (profile?.provider !== 'docker' || !profile.capabilities.gui
      || profile.capabilities.isolation !== 'host-container' || profile.capabilities.storageKind !== 'docker-volume'))
      || !run.vncHostPort || !/^[1-9]\d{0,4}$/.test(run.vncHostPort) || Number(run.vncHostPort) > 65535) {
      throw new Error('Original Docker VNC binding required');
    }

    return 'legacy';
  }

  private requirePrivateGuiProfile(run: WorkspaceRun) {
    if (!run.computerId || !run.placement || !this.profiles || run.vncHostPort != null) throw new Error('Private GUI machine authority is unavailable');
    const profile = this.profiles.resolvePlacement(run.placement);
    if (!profile.enabled || profile.provider !== 'docker' || profile.capabilities.gui !== true
      || profile.capabilities.isolation !== 'dedicated-machine' || profile.capabilities.storageKind !== 'machine-ext4'
      || profile.machine?.guiProfile !== 'gui-v1') throw new Error('Private GUI machine policy is unavailable');
    return profile;
  }

  private vncTtlSeconds(): number {
    return 2 * (this.config.getOptionalNumber('workspace-executor.durable.accessTokenSeconds') ?? 3600) + 300;
  }
}
