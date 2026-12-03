import { WorkspaceCapacityFullError } from '../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { WorkspaceConnectionAuthoritySchema, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceExecutionProfile, WorkspaceProviderSelection } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceLifecycleContext, WorkspaceRunnerProviderService, WorkspaceRunnerStartRequest,
  WorkspaceStorageBinding } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { MachineWorkspaceControlService } from '../../../application/services/machines/MachineWorkspaceControlService.js';

/** Fixed profile, narrow lifecycle intents. No Docker client, host paths or untrusted environment forwarding. */
export class MachineWorkspaceRunnerProviderService implements WorkspaceRunnerProviderService {
  constructor(private readonly profile: WorkspaceExecutionProfile, private readonly control: MachineWorkspaceControlService,
    private readonly defaultImage: string, private readonly callbackCaPem?: string, private readonly guiImage?: string) {
    if (!profile.machine) throw new Error('Machine execution profile is required');
  }

  async resolveImage(image: string): Promise<string> {
    const guiAlias = this.profile.machine!.guiProfile === 'gui-v1' && this.profile.capabilities.gui === true
      && this.guiImage !== undefined && image === this.guiImage;
    if (image !== this.defaultImage && image !== this.profile.machine!.supervisorImage && !guiAlias) {
      throw new Error('Machine runner image is not authorized by its profile');
    }
    return this.profile.machine!.supervisorImage;
  }

  async prepareStorage(storage: WorkspaceStorageBinding, _placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void> {
    // No remote side effect until the lease-bound ensure; the agent verifies and creates retained storage there.
    await this.control.validateStorage(this.profile, storage, lifecycle);
  }

  async startWorkspace(args: WorkspaceRunnerStartRequest) {
    if (args.runnerProvider !== 'docker' || args.runnerImage !== this.profile.machine!.supervisorImage || args.ports) throw new Error('Machine workspace request is not authorized');
    if (!args.storage || args.lifecycle?.lease.workspaceId !== args.runId) throw new Error('Machine workspace requires its retained storage and lifecycle binding');
    await this.control.validateStorage(this.profile, args.storage, args.lifecycle);
    const authority = connectionAuthority(args, this.callbackCaPem);
    const result = await this.control.execute(this.profile, args.lifecycle, 'workspace.ensure', authority.generation, authority);
    if (this.profile.hosted && result.state === 'rejected' && result.code === 'capacity_unavailable') {
      throw new WorkspaceCapacityFullError();
    }
    if (result.state !== 'running') throw new Error(`Machine provisioning requires recovery: ${result.state}`);

    return { runnerId: `gaia-workspace-${args.runId}-${authority.generation}`, status: 'running' as const, startedAt: new Date() };
  }

  async stopWorkspace(id: string, _placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void> {
    const generation = runnerGeneration(id, lifecycle);
    const result = await this.control.execute(this.profile, lifecycle, 'workspace.stop', generation);
    if (!['stopped', 'deleted'].includes(result.state)) throw new Error(`Machine writer fencing is unconfirmed: ${result.state}`);
  }

  async deleteStorage(storage: WorkspaceStorageBinding, _placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void> {
    await this.control.validateManagementStorage(this.profile, storage, lifecycle);
    const result = await this.control.execute(this.profile, lifecycle, 'workspace.delete', Math.max(1, lifecycle!.lease.generation));
    if (result.state !== 'deleted') throw new Error(`Machine storage deletion is unconfirmed: ${result.state}`);
  }

  async inspectWorkspace(id: string, _placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext) {
    const state = await this.inspectWorkspaceState(id, undefined, lifecycle);
    return { runnerId: id, state };
  }

  async inspectWorkspaceState(id: string, _placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<'starting' | 'running' | 'stopped'> {
    const result = await this.control.execute(this.profile, lifecycle, 'workspace.observe', runnerGeneration(id, lifecycle));
    if (result.state === 'running') return 'running';
    if (result.state === 'stopped' || result.state === 'deleted') return 'stopped';
    if (result.state === 'outcome_unknown' || result.state === 'accepted') return 'starting';
    throw new Error('Machine observation requires recovery');
  }
}

function runnerGeneration(id: string, lifecycle?: WorkspaceLifecycleContext): number {
  if (!lifecycle) throw new Error('Machine runner operation requires a lifecycle lease');
  const match = /^gaia-workspace-([a-f0-9-]{36})-([1-9]\d*)$/.exec(id), generation = Number(match?.[2]);
  if (match?.[1] !== lifecycle.lease.workspaceId || !Number.isSafeInteger(generation)) throw new Error('Machine runner identity conflicts');
  return generation;
}

function connectionAuthority(args: WorkspaceRunnerStartRequest, caPem?: string): WorkspaceConnectionAuthority {
  const env = args.env, allowed = new Set(['RUN_ID', 'RUN_TOKEN', 'RUN_GENERATION', 'RUN_REFRESH_TOKEN', 'RUN_TOKEN_EXPIRES_AT',
    'WORKSPACE_DIR', 'WORKSPACE_STATE_DIR', 'RUNNING_IN_DOCKER', 'BACKEND_HTTP_URL', 'BACKEND_WS_URL']);
  if (Object.keys(env).some(key => !allowed.has(key)) || env.RUN_ID !== args.runId
    || env.WORKSPACE_DIR !== '/workspace' || env.WORKSPACE_STATE_DIR !== '/workspace-state' || env.RUNNING_IN_DOCKER !== 'true') {
    throw new Error('Machine supervisor environment is not authorized');
  }
  const authority = WorkspaceConnectionAuthoritySchema.parse({ workspaceId: args.runId, generation: Number(env.RUN_GENERATION),
    token: env.RUN_TOKEN, refreshToken: env.RUN_REFRESH_TOKEN, expiresAt: env.RUN_TOKEN_EXPIRES_AT,
    httpUrl: env.BACKEND_HTTP_URL, websocketUrl: env.BACKEND_WS_URL, ...(caPem ? { caPem } : {}) });
  if (authority.generation !== args.lifecycle?.lease.generation || Date.parse(authority.expiresAt) <= Date.now()) throw new Error('Machine runner credentials are stale');

  return authority;
}
