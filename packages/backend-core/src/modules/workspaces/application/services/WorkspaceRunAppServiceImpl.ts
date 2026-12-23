import { usesWorkspaceGuiActivities } from '../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import type { WorkspaceGuiControlRepository } from '../../domain/ports/repositories/WorkspaceGuiControlRepository.js';
import { workspaceCommandHash } from '../../../../shared/utils/workspaceCommandIdentity.js';
import { mayLeaveWorkspaceEffects } from '../../../../shared/domain/models/workspaces/WorkspaceGuiActivity.js';
import { markWorkspaceRouteUnavailableBeforeCommand } from '../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { MachineRouteUnavailableError } from '../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import { inject, injectable, optional } from "inversify";
import { v4 as uuidv4 } from "uuid";
import {
  parseWorkspaceRunnerProvider,
  sameWorkspaceRunnerBinding,
  hasWorkspaceExecutionExpired,
  WorkspaceRun,
  WorkspaceRunnerProvider,
  type WorkspaceRunPageOptions,
} from "../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import { WorkspaceRunAppService } from "../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import { WorkspaceRunRepository } from "../../domain/ports/repositories/WorkspaceRunRepository.js";
import { WorkspaceTypes } from "../../infrastructure/di/types.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { JwtService } from "../../../../shared/interfaces/JwtService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import crypto from "node:crypto";
import { localDockerGuiRequested } from '../../domain/policies/LocalDockerProfile.js';
import { workspaceVncPorts } from "./workspaceVncPorts.js";
import { VncPasswordCache } from "../../../../core/infrastructure/ai/tools/implementations/workspace-gui/cache/VncPasswordCache.js";
import { WorkspaceRunnerProviderService } from "../../domain/ports/providers/WorkspaceRunnerProviderService.js";
import { DurableWorkspaceService } from './DurableWorkspaceService.js';
import { WorkspaceCommandRecoveryService } from './WorkspaceCommandRecoveryService.js';
import { WorkspaceRunAuthenticationError } from '../../domain/errors/WorkspaceRunAuthenticationError.js';
import type { WorkspaceExecutionProfiles } from '../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import type { WorkspaceProviderSelection } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ComputerAppService } from '../../../../shared/application/services/computers/ComputerAppService.js';
import type { RunLifecycleLookup } from '../../../../shared/application/services/runs/RunLifecycleLookup.js';
import { WorkspaceAdmissionPlacementResolver } from './computers/WorkspaceAdmissionPlacementResolver.js';
import { requireWorkspaceGuiParentAuthority } from './gui/WorkspaceGuiRunAuthority.js';
import { WorkspaceGuiControlError } from '../../domain/models/WorkspaceGuiControl.js';
import { sameWorkspaceGuiWaitAuthority, type WorkspaceGuiWaitAuthority } from '../../../../shared/application/services/workspaces/desktop/WorkspaceGuiWaitAuthority.js';

@injectable()
export class WorkspaceRunAppServiceImpl implements WorkspaceRunAppService {
  constructor(
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly repo: WorkspaceRunRepository,
    @inject(SharedTypes.JwtService) private readonly jwtService: JwtService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.VncPasswordCache) private readonly vncPasswordCache: VncPasswordCache,
    @inject(WorkspaceTypes.WorkspaceRunnerProviderService) private readonly runnerProviderService: WorkspaceRunnerProviderService,
    @inject(WorkspaceTypes.DurableWorkspaceService) @optional() private readonly durableWorkspaces?: DurableWorkspaceService,
    @inject(WorkspaceTypes.WorkspaceCommandRecoveryService) @optional() private readonly commandRecovery?: WorkspaceCommandRecoveryService,
    @inject(WorkspaceTypes.WorkspaceExecutionProfiles) @optional() private readonly profiles?: WorkspaceExecutionProfiles,
    @inject(SharedTypes.ComputerAppService) @optional() private readonly computers?: ComputerAppService,
    @inject(SharedTypes.RunLifecycleLookup) @optional() private readonly lifecycle?: RunLifecycleLookup,
    @inject(WorkspaceTypes.WorkspaceGuiControlRepository) @optional() private readonly controls?: WorkspaceGuiControlRepository,
  ) { }

  async startRun(args: {
    userId: string;
    parentRunId?: string;
    conversationId?: string;
    runnerImage: string;
    runnerProvider: WorkspaceRunnerProvider;
    profileId?: string;
    computerId?: string;
    requiresGui?: boolean;
    metadata?: any;
    expiresAt?: Date;
    maxDurationMs?: number;
    idleTimeoutMs?: number;
    abortSignal?: AbortSignal;
    durable?: boolean;
  }): Promise<{
    run: WorkspaceRun,
    vncPassword?: string,
    vncHostPort?: string
  }> {
    args.abortSignal?.throwIfAborted();
    if (!(this.configService.getOptionalBoolean('workspace-executor.enabled') ?? false)) {
      throw new Error("Workspace execution is disabled");
    }
    const configuredProvider = parseWorkspaceRunnerProvider(
      this.configService.getOptionalString('workspace-executor.provider') ?? 'docker',
    );
    const { computer, placement, provider } = await new WorkspaceAdmissionPlacementResolver(this.profiles, this.computers, this.lifecycle)
      .resolve(args, configuredProvider);
    args = { ...args, runnerProvider: provider, computerId: computer?.id };

    if (args.durable) return this.requireDurableService().start(args, placement);

    // Tool callers may omit the conversation. Bind it once to the owner-checked parent at admission.
    const conversationId = args.conversationId ?? (provider === 'docker' && args.parentRunId
      ? (await this.lifecycle?.getRunState(args.parentRunId, args.userId))?.conversationId : undefined);
    const runId = uuidv4();
    const maxDurationMs = args.maxDurationMs ?? 3_600_000;
    const tokenGraceSeconds = this.configService.getOptionalNumber('workspace-executor.tokenGraceSeconds') ?? 300;
    const issuedAt = Math.floor(Date.now() / 1000);
    const ttl = Math.ceil(maxDurationMs / 1000) + tokenGraceSeconds;
    const runToken = this.getRunToken(runId, args.userId, ttl, issuedAt, provider);

    let vncPassword: string | undefined;

    if (provider === 'docker' ? localDockerGuiRequested(args) : args.runnerImage.includes("gui")) {
      vncPassword = crypto.randomBytes(12).toString("base64").replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
      await this.vncPasswordCache.set(runId, vncPassword, 28800); // Stores in cache for 8 hours
    }

    const run: Omit<WorkspaceRun, 'createdAt' | 'startedAt' | 'finishedAt'> = {
      id: runId,
      userId: args.userId,
      parentRunId: args.parentRunId,
      conversationId,
      status: "starting",
      runnerImage: args.runnerImage,
      runnerProvider: args.runnerProvider,
      ...(placement ? { placement } : {}),
      ...(vncPassword && provider === 'docker' ? { gui: true } : {}),
      ...(computer ? { computerId: computer.id } : {}),
      metadata: args.metadata,
      expiresAt: args.expiresAt,
      maxDurationMs,
      idleTimeoutMs: args.idleTimeoutMs,
    };
    await this.repo.create(run);

    const envVars: Record<string, string> = {
      RUN_ID: runId,
      RUN_TOKEN: runToken,
      RUN_TOKEN_EXPIRES_AT: new Date((issuedAt + ttl) * 1000).toISOString(),
      RUNNING_IN_DOCKER: "true",
      WORKSPACE_DIR: '/workspace',
      BACKEND_HTTP_URL: this.configService.getString('workspace-executor.callbackHttpUrl'),
      BACKEND_WS_URL: this.configService.getString('workspace-executor.callbackWebSocketUrl'),
    };
    if (provider === 'docker') {
      envVars.GAIA_LOCAL_ARTIFACT_TOTAL_BYTES = String(this.configService.getOptionalNumber('workspace-executor.artifacts.maxTotalBytes') ?? 262_144_000);
    }
    if (vncPassword) envVars["VNC_PASSWORD"] = vncPassword;

    let result: Awaited<ReturnType<WorkspaceRunnerProviderService["startWorkspace"]>>;
    try {
      result = await this.runnerProviderService.startWorkspace({
        runId,
        runnerImage: args.runnerImage,
        runnerProvider: args.runnerProvider,
        placement,
        env: envVars,
        ports: vncPassword ? workspaceVncPorts(this.configService) : undefined,
        metadata: args.metadata,
        abortSignal: args.abortSignal,
      });
    } catch (error) {
      await this.repo.transitionStatus(runId, ["starting"], "failed", {
        lastError: error instanceof Error ? error.message : "Workspace provider failed",
        finishedAt: new Date(),
      });
      await this.cleanupStartedWorkspace(runId, undefined, Boolean(vncPassword), placement ?? { provider: args.runnerProvider });
      throw error;
    }

    if (result.status === "failed") {
      await this.repo.transitionStatus(runId, ["starting"], "failed", { lastError: result.error, finishedAt: new Date() });
      await this.cleanupStartedWorkspace(runId, result.runnerId, Boolean(vncPassword), placement ?? { provider: args.runnerProvider });
      throw new Error(`Runner container failed: ${result.error}`);
    }

    const started = await this.repo.transitionStatus(runId, ["starting"], "running", { runnerId: result.runnerId, startedAt: new Date() });
    if (!started) {
      await this.cleanupStartedWorkspace(runId, result.runnerId, Boolean(vncPassword), placement ?? { provider: args.runnerProvider });
      throw new Error("Workspace run state changed before the runner started");
    }

    // For non GUI images, vncPassword/vncHostPort will be undefined
    return {
      run: await this.repo.findById(runId) as WorkspaceRun,
      vncPassword,
      vncHostPort: result.vncHostPort
    };
  }

  usesGuiActivities(run: WorkspaceRun): boolean {
    if (!this.profiles) throw new WorkspaceGuiControlError('authority_unavailable');
    return usesWorkspaceGuiActivities(run, this.profiles);
  }

  usesIsolatedGit(run: WorkspaceRun): boolean {
    if (this.isLocalDocker(run)) return true;
    if (run.runnerProvider !== 'docker' || !run.durable || !run.computerId) return false;
    return !run.gui || this.usesGuiActivities(run);
  }

  private isLocalDocker(run: WorkspaceRun): boolean {
    if (run.runnerProvider !== 'docker') return false;
    if (!run.placement && !run.computerId) return true;
    if (!this.profiles || run.placement?.provider !== 'docker') throw new WorkspaceRunAuthenticationError('Current Computer placement required');
    return !this.profiles.resolvePlacement(run.placement).machine;
  }

  async withPrivateGuiActivity<T>(run: WorkspaceRun, action: string, perform: () => Promise<T>): Promise<T> {
    if (!run.gui || !run.computerId || !run.durable || !this.usesGuiActivities(run)) return perform();
    if (!run.parentRunId || !run.generation || !this.controls?.beginActivity || !this.controls.settleActivity) {
      throw new WorkspaceGuiControlError('authority_unavailable');
    }
    const binding = { workspaceId: run.id, userId: run.userId, parentRunId: run.parentRunId, generation: run.generation };
    const operationId = crypto.randomUUID();
    const activity = { operationId, action, requestHash: workspaceCommandHash(action, { operationId }) };
    if (!await this.controls.beginActivity(binding, activity)) throw new WorkspaceGuiControlError('authority_unavailable');
    const value = await perform();
    // Successful finish retires this generation. Issued Git credentials can outlive the request.
    if (action !== 'workspace_finish' && !mayLeaveWorkspaceEffects(action)) await this.controls.settleActivity(binding, activity);

    return value;
  }

  async finishRun(runId: string, error?: string, signal?: AbortSignal): Promise<void> {
    const run = await this.repo.findById(runId);
    if (!run) throw new Error("Run not found");
    if (run.durable) {
      if (run.status !== 'running') return this.requireDurableService().finish(run, error, signal);
      return this.withPrivateGuiActivity(run, 'workspace_finish', () => this.requireDurableService().finish(run, error, signal));
    }
    const terminalStatus = error ? "failed" : "completed";
    if (run.status === terminalStatus) return;
    if (TERMINAL_WORKSPACE_RUN_STATUSES.has(run.status)) {
      throw new Error("Workspace run has already reached a different terminal state");
    }
    const finished = await this.repo.transitionStatus(runId, [run.status], terminalStatus, {
      lastError: error,
      finishedAt: new Date()
    });
    if (!finished) {
      const winner = await this.repo.findById(runId);
      if (winner?.status === terminalStatus) return;
      throw new Error("Workspace run has already reached a different terminal state");
    }

    if (run.gui || run.runnerImage?.includes("gui")) {
      await this.vncPasswordCache.delete(runId);
    }

    // Stop/remove container if still running
    if (run.runnerId) {
      try {
        const candidateName = run.runnerProvider === 'docker' ? `gaia-workspace-${run.id}-1` : undefined;
        await this.runnerProviderService.stopWorkspace(run.runnerId, run.placement ?? { provider: run.runnerProvider }, undefined, candidateName);
      } catch {
        console.log(`Container ${run.runnerId} already stopped or not found, skipping stop command`);
      }
    }
  }

  async getRun(runId: string): Promise<WorkspaceRun | null> {
    return this.repo.findById(runId);
  }

  async requireActiveRun(runId: string, userId: string, parentRunId?: string): Promise<WorkspaceRun> {
    const run = await this.requireLocalActiveRun(runId,userId,parentRunId);
    if (run.durable && run.gui === true) {
      try { await this.requireDurableService().requireMachineGuiAccess(run); }
      catch (error) {
        if (error instanceof MachineRouteUnavailableError) markWorkspaceRouteUnavailableBeforeCommand(error,
          { workspaceId: run.id, userId: run.userId, parentRunId: run.parentRunId });
        throw error;
      }
    }
    return run;
  }

  /** Route-independent identity is internal to read-only control waits, never command authorization. */
  async readGuiControlWaitAuthority(runId: string,userId: string,parentRunId: string): Promise<WorkspaceGuiWaitAuthority> {
    const run = await this.requireLocalActiveRun(runId,userId,parentRunId);
    if (!run.durable || run.gui !== true || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1) throw new WorkspaceGuiControlError('authority_unavailable');
    await requireWorkspaceGuiParentAuthority(this.lifecycle,run);
    const machine = await this.requireDurableService().readGuiWaitIdentity(run);
    const current = await this.requireLocalActiveRun(runId,userId,parentRunId);
    if (!sameWorkspaceGuiWaitAuthority({ run,machine },{ run: current,machine })) throw new WorkspaceGuiControlError('authority_unavailable');
    await requireWorkspaceGuiParentAuthority(this.lifecycle,current);

    return { run: current,...(machine ? { machine } : {}) };
  }

  private async requireLocalActiveRun(runId: string,userId: string,parentRunId?: string): Promise<WorkspaceRun> {
    const run = await this.repo.findById(runId);
    if (!run || run.userId !== userId) throw new Error('Workspace run not found');
    if (TERMINAL_WORKSPACE_RUN_STATUSES.has(run.status)) throw new Error('Workspace run is no longer active');
    if (run.durable && run.status !== 'running') throw new Error('Workspace executor is not ready');
    if (hasWorkspaceExecutionExpired(run)) throw new Error('Workspace run has expired');
    if (parentRunId && run.parentRunId !== parentRunId) throw new Error('Workspace run does not belong to this AI Run');
    return run;
  }

  async listActiveRuns(userId: string): Promise<WorkspaceRun[]> {
    return this.repo.findActiveRunsByUserId(userId);
  }

  async verifyRunTokenAndGetRun(runToken: string, transport?: 'standard-socket'): Promise<WorkspaceRun> {
    const { run, localSupervisor } = await this.verifyRunnerCredential(runToken);
    if (transport === 'standard-socket' && run.durable && run.gui && run.placement
      && this.requireDurableService().requiresPrivateGuiTransport(run)) {
      throw new WorkspaceRunAuthenticationError('Private GUI transport is required for this machine workspace');
    }
    if (transport === 'standard-socket' && localSupervisor !== this.isLocalDocker(run)) {
      throw new WorkspaceRunAuthenticationError('Current supervisor credential required');
    }
    return run;
  }

  async verifyGuiRunnerCredential(runToken: string): Promise<{ readonly run: WorkspaceRun; readonly expiresAt: string }> {
    return this.verifyRunningMachineCredential(runToken, 'gui');
  }

  async verifyIsolatedGitRunnerCredential(runToken: string) {
    const credential = await this.verifyRunnerCredential(runToken);
    const { run, expiresAt, localSupervisor } = credential;
    if (!this.isLocalDocker(run)) return this.verifyRunningMachineCredential(runToken, 'git', credential);
    // An earlier single-container credential must never authorize a new supervisor command.
    if (!localSupervisor || !expiresAt || run.status !== 'running' || !run.parentRunId) {
      throw new WorkspaceRunAuthenticationError('Current local supervisor credential required');
    }
    await this.requireGuiParentAuthority(run);
    return Object.freeze({ run: Object.freeze({ ...run }), expiresAt, localSupervisor: true });
  }

  private async verifyRunningMachineCredential(runToken: string, purpose: 'gui' | 'git',
    verified?: { run: WorkspaceRun; expiresAt?: string }) {
    const original = verified ?? await this.verifyRunnerCredential(runToken), run = { ...original.run };
    const eligible = purpose === 'gui' ? run.gui === true : this.usesIsolatedGit(run);
    if (!run.durable || !eligible || run.status !== 'running' || !run.parentRunId
      || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1 || !original.expiresAt) {
      throw new WorkspaceRunAuthenticationError('Current durable machine Run credential required');
    }
    await this.requireGuiParentAuthority(run);
    try {
      if (run.gui) await this.requireDurableService().requirePrivateGuiAccess(run);
      else await this.requireDurableService().requireHeadlessMachineAccess(run);
    }
    catch { throw new WorkspaceRunAuthenticationError('Current private GUI machine authority required'); }
    const current = await this.verifyRunnerCredential(runToken);
    if (current.expiresAt !== original.expiresAt || current.run.status !== 'running' || !sameWorkspaceRunnerBinding(run, current.run)) {
      throw new WorkspaceRunAuthenticationError('GUI machine authority changed');
    }
    await this.requireGuiParentAuthority(current.run);

    return Object.freeze({ run: Object.freeze({ ...current.run }), expiresAt: original.expiresAt });
  }

  private async requireGuiParentAuthority(run: WorkspaceRun): Promise<void> {
    try { await requireWorkspaceGuiParentAuthority(this.lifecycle, run); }
    catch (error) {
      if (error instanceof WorkspaceGuiControlError) {
        throw new WorkspaceRunAuthenticationError('Current controlling GUI Run authority required', { cause: error });
      }
      throw error;
    }
  }

  async verifyGuiRunnerTransportCredential(runToken: string): Promise<{ readonly run: WorkspaceRun; readonly expiresAt: string }> {
    const original = await this.verifyRunnerCredential(runToken), run = { ...original.run };
    if (run.status === 'running') return this.verifyGuiRunnerCredential(runToken);
    if (!run.durable || run.gui !== true || run.status !== 'starting' || !run.parentRunId
      || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1 || !original.expiresAt
      || !await this.durableWorkspaces?.verifyStartingGuiTransport(run)) {
      throw new WorkspaceRunAuthenticationError('Current GUI transport launch authority required');
    }
    // Do not adopt another generation/owner while the asynchronous launch checks settle.
    const current = await this.verifyRunnerCredential(runToken);
    if (current.expiresAt !== original.expiresAt || !['starting', 'running'].includes(current.run.status)
      || current.run.userId !== run.userId || current.run.parentRunId !== run.parentRunId
      || current.run.conversationId !== run.conversationId || current.run.computerId !== run.computerId
      || current.run.generation !== run.generation || current.run.runnerId !== run.runnerId || current.run.gui !== true
      || current.run.placement?.provider !== run.placement?.provider || current.run.placement?.profileId !== run.placement?.profileId
      || current.run.placement?.profileRevision !== run.placement?.profileRevision) {
      throw new WorkspaceRunAuthenticationError('GUI transport launch authority changed');
    }

    return Object.freeze({ run: Object.freeze({ ...current.run }), expiresAt: original.expiresAt });
  }

  private async verifyRunnerCredential(runToken: string): Promise<{ run: WorkspaceRun; expiresAt?: string; localSupervisor: boolean }> {
    const secret = this.configService.getOptionalString('workspace-executor.jwtSecret');
    if (!secret) throw new Error("workspace-executor.jwtSecret is not set");

    let payload: any;
    try {
      payload = this.jwtService.verify(runToken, secret, {
        algorithms: ["HS256"],
        audience: "gaia-runner-ws",
        issuer: "gaia-backend",
      });
    } catch (err: any) {
      throw new WorkspaceRunAuthenticationError("Invalid or expired run token", { cause: err });
    }

    if (!payload || payload.scope !== "runner" || !payload.sub || !payload.ownerId) {
      throw new WorkspaceRunAuthenticationError("Invalid run token claims");
    }

    const runId = payload.sub;
    const userId = payload.ownerId;

    const run = await this.repo.findById(runId);
    if (!run) throw new WorkspaceRunAuthenticationError("Run not found");
    if (run.userId !== userId) throw new WorkspaceRunAuthenticationError("Token userId does not match run owner");
    if (run.durable && (payload.generation !== run.generation || payload.protocol !== 2)) {
      throw new WorkspaceRunAuthenticationError('Workspace executor credential has been superseded');
    }
    if (run.durable && !['starting', 'running'].includes(run.status)) {
      throw new WorkspaceRunAuthenticationError('Workspace executor credential is no longer active');
    }
    if (TERMINAL_WORKSPACE_RUN_STATUSES.has(run.status)) throw new WorkspaceRunAuthenticationError("Workspace run is no longer active");
    if (hasWorkspaceExecutionExpired(run)) throw new WorkspaceRunAuthenticationError("Workspace run has expired");
    // Private machine operations also bind their authorization to the signed credential expiry.
    const exp: unknown = payload.exp;
    const expiresAt = typeof exp === 'number' && Number.isSafeInteger(exp) && exp > 0
      && exp * 1000 > Date.now() && Number.isSafeInteger(exp * 1000) && exp * 1000 <= 8_640_000_000_000_000
      ? new Date(exp * 1000).toISOString() : undefined;
    return { run, localSupervisor: payload.localSupervisor === true, ...(expiresAt ? { expiresAt } : {}) };
  }

  async getVncPassword(runId: string, userId: string): Promise<string | undefined> {
    const run = await this.repo.findById(runId);
    if (!run) return undefined;
    if (run.userId !== userId) return undefined;
    return await this.vncPasswordCache.get(runId);
  }

  async renewCredentials(runId: string, renewalToken: string, generation: number) {
    return this.requireDurableService().renewCredentials(runId, renewalToken, generation);
  }

  async listRetainedRuns(userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRun[]> {
    return this.requireDurableService().list(userId, options);
  }

  async listRetainedRunsPage(userId: string, options?: WorkspaceRunPageOptions) {
    return this.requireDurableService().listPage(userId, options);
  }

  async inspectOwnedRun(runId: string, userId: string): Promise<WorkspaceRun> {
    return this.requireDurableService().requireOwned(runId, userId);
  }

  async deleteRetainedRun(runId: string, userId: string): Promise<void> {
    return this.requireDurableService().delete(runId, userId);
  }

  async attachRunWorkspaces(userId: string, conversationId: string, parentRunId: string, workspaceIds: string[], abortSignal?: AbortSignal): Promise<void> {
    if (workspaceIds.length === 0) return;
    return this.requireDurableService().attach(userId, conversationId, parentRunId, workspaceIds, abortSignal);
  }

  async onRunTerminal(parentRunId: string, userId: string): Promise<void> {
    await this.durableWorkspaces?.onRunTerminal(parentRunId, userId);
  }

  async reconcileDurableRuns(abortSignal?: AbortSignal): Promise<void> {
    await this.durableWorkspaces?.reconcile(abortSignal);
  }

  async reconcileToolInvocation(input: Parameters<NonNullable<WorkspaceRunAppService['reconcileToolInvocation']>>[0]) {
    return this.commandRecovery?.reconcile(input) ?? { status: 'unknown' as const };
  }

  private requireDurableService(): DurableWorkspaceService {
    if (!this.durableWorkspaces) throw new Error('Durable workspace services are unavailable');
    return this.durableWorkspaces;
  }

  private getRunToken(runId: string, userId: string, ttlSeconds: number, issuedAt: number, provider: WorkspaceRunnerProvider): string {
    const secret = this.configService.getOptionalString('workspace-executor.jwtSecret');
    if (!secret) throw new Error("workspace-executor.jwtSecret is not set");

    return this.jwtService.sign(
      { scope: "runner", ownerId: userId, iat: issuedAt, ...(provider === 'docker' && { localSupervisor: true }) },
      secret,
      {
        algorithm: "HS256",
        subject: runId,
        audience: "gaia-runner-ws",
        issuer: "gaia-backend",
        expiresIn: ttlSeconds,
      }
    );
  }

  private async cleanupStartedWorkspace(
    runId: string,
    runnerId: string | undefined,
    hasVncPassword: boolean,
    selection: WorkspaceProviderSelection,
  ): Promise<void> {
    if (hasVncPassword) {
      await this.vncPasswordCache.delete(runId).catch(() => undefined);
    }
    if (runnerId) {
      await this.runnerProviderService.stopWorkspace(runnerId, selection).catch(() => undefined);
    }
  }
}

const TERMINAL_WORKSPACE_RUN_STATUSES = new Set(["completed", "failed", "cancelled", "timeout", "retained", "deleting", "deleted"]);
