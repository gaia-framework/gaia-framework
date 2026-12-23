import path from 'node:path';
import type { LocalSupervisorConfiguration } from '../local/LocalSupervisorConfiguration.js';
import { ActionExecutorCore, type ActionEnvironment, type ActionRequest, type ActionResponse } from '@gaia-framework/action-executor-core';
import { publishIsolatedArtifacts } from './publishIsolatedArtifacts.js';
import { CommandJournal } from '../../runtime/CommandJournal.js';
import { RunnerConnection } from '../../runtime/RunnerConnection.js';
import { WorkspaceCommandDispatcher } from '../../runtime/WorkspaceCommandDispatcher.js';
import { WorkloadActionClient } from '../transport/WorkloadActionClient.js';
import type { SupervisorConfiguration } from './SupervisorConfiguration.js';
import { LinuxJournalDurability } from './LinuxJournalDurability.js';
import { GuiEgressBroker } from './desktop/GuiEgressBroker.js';
import { ManagedGitCloneTransport } from './git/ManagedGitCloneTransport.js';
import { ManagedGitCommitTransport } from './git/ManagedGitCommitTransport.js';
import { ManagedGitRemoteTransport } from './git/ManagedGitRemoteTransport.js';

/** Trusted process: owns durable claims and Run authority; never runs shell/workload code. */
export class IsolatedSupervisor {
  readonly #connection: RunnerConnection;
  readonly #dispatcher: WorkspaceCommandDispatcher;
  readonly #client: WorkloadActionClient;
  private stopping = false;
  private stopped?: Promise<void>;
  readonly #broker?: GuiEgressBroker;

  constructor(config: SupervisorConfiguration | LocalSupervisorConfiguration, paths: { workspace: string; state: string; socket: string }, onFatal?: () => void) {
    const env: ActionEnvironment = { rootDir: paths.workspace, runId: config.workspaceId,
      runToken: config.token, backendHttpUrl: config.httpUrl };
    const localDocker = 'localDocker' in config;
    this.#client = new WorkloadActionClient(paths.socket, { workspaceId: config.workspaceId, generation: config.generation }, undefined, localDocker);
    const trusted = new ActionExecutorCore();
    const commits = new ManagedGitCommitTransport(this.#client);
    const authorize = (request: ActionRequest) => this.#connection.captureCloneConnection(request);
    const remotes = new ManagedGitRemoteTransport(commits, this.#client, config.generation, authorize,
      undefined, undefined, undefined, localDocker);
    const workload = new ManagedGitCloneTransport(remotes, this.#client, config.generation, authorize, undefined, localDocker);
    trusted.registerAction('publish_artifacts', (payload, context) => publishIsolatedArtifacts(payload, context,
      { stateDirectory: paths.state, localDocker, maximumBytes: localDocker ? config.artifactTotalBytes : 128 * 1024 * 1024 }));
    const transport = { handleMessage: (request: ActionRequest, context: { env: ActionEnvironment; sendResp: (response: ActionResponse) => void }) =>
      request.action === 'publish_artifacts' ? trusted.handleMessage(request, context) : workload.handleMessage(request, context) };
    // Ephemeral local runs use a private, container-scoped journal for command-bound Git grants.
    const journal = new CommandJournal(path.join(paths.state, 'commands'), new LinuxJournalDurability());
    this.#dispatcher = config.refreshToken
      ? new WorkspaceCommandDispatcher(transport, env, journal)
      : new WorkspaceCommandDispatcher(transport, env, undefined, journal);
    this.#connection = new RunnerConnection({ websocketUrl: config.websocketUrl, httpUrl: config.httpUrl,
      runId: config.workspaceId, token: config.token, generation: config.refreshToken ? config.generation : undefined, refreshToken: config.refreshToken,
      expiresAt: config.expiresAt, environment: env, wheelJournal: journal, execute: request => this.#dispatcher.execute(request), gui: Boolean(config.guiDelivery),
      videoSocket: config.guiDelivery ? path.join(path.dirname(paths.socket), 'desktop-video.sock') : undefined, onGuiUnavailable: () => this.#broker?.revoke(),
      onFatal: () => { onFatal?.(); void this.stop().catch(() => { process.exitCode = 1; }); } });
    if (config.guiDelivery) this.#broker = new GuiEgressBroker({ workspaceId: config.workspaceId, generation: config.generation },
      config.guiDelivery, hostname => this.#connection.authorizeGui(hostname),
      [new URL(config.httpUrl).hostname.toLowerCase(), new URL(config.websocketUrl).hostname.toLowerCase()]);
  }

  async start(): Promise<void> {
    try {
      if (this.#broker) await this.#dispatcher.openGuiActivityHistory();
      await this.#dispatcher.restoreWorkingDirectory();
      if (this.stopping) return;
      await this.#broker?.start();
      if (!this.stopping) this.#connection.start();
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      try { await this.#broker?.stop(); } catch (error_) { cleanupErrors.push(error_); }
      if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], 'GUI supervisor startup failed', { cause: error });
      throw error;
    }
  }

  stop(): Promise<void> {
    if (this.stopped) return this.stopped;
    this.stopping = true;
    this.#connection.stop();
    this.#dispatcher.abortAll();
    // This is an explicit shutdown deadline, never a command-duration policy.
    const deadline = setTimeout(() => this.#client.close(), 5000);
    deadline.unref();
    this.stopped = (async () => {
      const settled = await Promise.allSettled([this.#broker?.stop(), this.#connection.drainGui()]);
      const errors = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, 'GUI supervisor shutdown failed', { cause: errors[0] });
    })();

    return this.stopped;
  }
}
