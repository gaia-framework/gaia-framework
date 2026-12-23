import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { CommandJournal } from './CommandJournal.js';
import type { WorkspaceActionTransport } from './WorkspaceActionTransport.js';

export class WorkspaceCommandDispatcher {
  private readonly controllers = new Map<string, AbortController>();
  private readonly output = new Map<string, { stdout: Buffer; stderr: Buffer; truncated: boolean }>();

  constructor(
    private readonly core: WorkspaceActionTransport,
    private readonly environment: ActionEnvironment,
    private readonly journal?: CommandJournal,
    private readonly ephemeralGitJournal?: CommandJournal,
  ) {}

  async openGuiActivityHistory(): Promise<void> { await this.journal?.openGuiActivityHistory(); }

  async restoreWorkingDirectory(): Promise<void> {
    const directory = await this.journal?.loadWorkingDirectory();

    if (!directory) return;

    const root = path.resolve(this.environment.rootDir);
    if (!isInside(root, path.resolve(directory))) throw new Error('Saved workspace directory is outside its storage root');
    const actualRoot = await realpath(root);
    const restored = await this.resolveSavedDirectory(directory, root, actualRoot);
    if (!isInside(actualRoot, restored)) throw new Error('Saved workspace directory is outside its storage root');

    this.environment.currentDir = restored;
    this.environment.workingDirectory = restored;
  }

  abortAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
  }

  async execute(request: ActionRequest): Promise<ActionResponse> {
    // Recovery inspects a command's record without creating another command record.
    if (request.action === 'workspace_gui_effect_status' && this.journal) {
      return { id: request.id, action: request.action, success: true,
        payload: { version: 1, activity: await this.journal.inspectGuiActivity() } };
    }
    if (request.action === 'gui_fence_pending') {
      const target = request.payload as { commandId?: string; requestHash?: string; action?: string } | null;
      if (!this.journal || !target?.commandId || !target.requestHash || !target.action) return failed(request, 'Invalid pending input');
      await this.journal.cancelUndeliveredInput(target.commandId, target.requestHash, target.action);
      return { id: request.id, action: request.action, success: true };
    }
    if (request.action === 'gui_drag_progress') {
      const sample = request.payload as { dragId?: string } | null;
      if (!this.journal || typeof sample?.dragId !== 'string' || !this.controllers.has(sample.dragId)) {
        return { id: request.id, action: request.action, success: true, payload: { accepted: false } };
      }
      // Ephemeral positions cannot claim, restart, or outlive the original durable drag.
      return this.invoke(request);
    }
    if (request.action === 'command_status') return this.control(request, this.journal ?? this.ephemeralGitJournal);
    if (request.action === 'exec_cancel' && this.ephemeralGitJournal) {
      if (getCommandId(request.payload) === request.id) return failed(request, 'A control command cannot target itself');
      return this.control(request, this.ephemeralGitJournal);
    }
    if (this.ephemeralGitJournal && request.action.startsWith('git_')) {
      return this.ephemeralGitJournal.execute(request, () => this.invoke(request));
    }

    if (['exec_status', 'exec_output', 'exec_cancel'].includes(request.action)) {
      return this.executeControl(request);
    }

    if (request.action === 'exec' || request.action.startsWith('git_')) await this.journal?.recordUncontainedActivity();
    if (request.action === 'exec' && isAsync(request.payload)) {
      return this.executeAsync(request);
    }

    return this.journal
      ? this.journal.execute(request, () => this.invoke(request))
      : this.invoke(request);
  }

  private async executeControl(request: ActionRequest): Promise<ActionResponse> {
    if (!this.journal) return failed(request, 'Durable workspace required');
    if (getCommandId(request.payload) === request.id) return failed(request, 'A control command cannot target itself');

    return this.journal.execute(request, () => this.control(request));
  }

  private async executeAsync(request: ActionRequest): Promise<ActionResponse> {
    if (!this.journal) return failed(request, 'Durable workspace required for asynchronous commands');

    const response = await this.journal.start(request, () => this.invoke(request));
    if (!response.success || isRunningAcknowledgment(response)) return response;

    return { ...response, payload: { commandId: request.id, status: 'completed', response } };
  }

  private async resolveSavedDirectory(directory: string, root: string, actualRoot: string): Promise<string> {
    try {
      const actual = await realpath(directory);
      if (!(await stat(actual)).isDirectory()) throw new Error('Saved workspace directory is not a directory');

      return actual;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;

      await this.journal?.saveWorkingDirectory(root);
      return actualRoot;
    }
  }

  private async control(request: ActionRequest, journal = this.journal): Promise<ActionResponse> {
    if (!journal) return failed(request, 'Durable workspace required');

    const commandId = getCommandId(request.payload);

    if (!commandId) return failed(request, 'commandId is required');

    const requestHash = request.payload && typeof request.payload === 'object' && 'requestHash' in request.payload
      ? request.payload.requestHash : undefined;
    const status = request.action === 'command_status';
    const wait = this.journal !== undefined && status && typeof requestHash === 'string' && request.payload && typeof request.payload === 'object'
      && 'waitForGuiReceipt' in request.payload && request.payload.waitForGuiReceipt === true;
    const state = wait ? await journal.inspectGuiReceipt(commandId, requestHash) : await journal.inspect(commandId);

    if (requestHash !== undefined && state.requestHash !== undefined && requestHash !== state.requestHash) {
      return failed(request, 'command_id_conflict');
    }

    if (request.action === 'exec_cancel') {
      if (journal === this.ephemeralGitJournal && state.status !== 'running') return failed(request, 'Active Git command required');
      this.controllers.get(commandId)?.abort();
    }

    const output = this.output.get(commandId);

    return {
      id: request.id,
      action: request.action,
      success: true,
      payload: {
        ...state,
        ...(status && this.journal?.supportsGuiReceiptWait && { supportsGuiReceiptWait: true }),
        ...(this.journal && status && state.status === 'not_found' ? { canFenceMissingGuiInput: true } : {}),
        ...(output ? { output: { stdout: output.stdout.toString('utf8'), stderr: output.stderr.toString('utf8'), truncated: output.truncated } } : {}),
      },
    };
  }

  private async invoke(request: ActionRequest): Promise<ActionResponse> {
    const controller = new AbortController();
    this.controllers.set(request.id, controller);
    const environment = { ...this.environment, abortSignal: controller.signal };
    Object.defineProperty(environment, 'runToken', { get: () => this.environment.runToken });

    if (request.action === 'exec' && isAsync(request.payload)) {
      environment.shell = { ...environment.shell, timeoutMs: null };
      this.output.set(request.id, { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false });
      environment.onShellOutput = (stream, chunk) => this.appendOutput(request.id, stream, chunk);
    }

    try {
      const response = await new Promise<ActionResponse>((resolve, reject) => {
        void this.core.handleMessage(request, {
          env: environment,
          sendResp: resolve,
        }).catch(reject);
      });

      if (request.action === 'cd' && response?.success) {
        const directory = environment.workingDirectory ?? environment.currentDir;

        if (directory) await this.journal?.saveWorkingDirectory(directory);

        this.environment.currentDir = environment.currentDir;
        this.environment.workingDirectory = environment.workingDirectory;
      }

      return response;
    } finally {
      this.controllers.delete(request.id);
      this.output.delete(request.id);
    }
  }

  private appendOutput(id: string, stream: 'stdout' | 'stderr', chunk: Uint8Array): void {
    const output = this.output.get(id);

    if (!output) return;

    const available = Math.max(0, 1024 * 1024 - output[stream].byteLength);
    output[stream] = Buffer.concat([output[stream], chunk.subarray(0, available)]);
    output.truncated ||= chunk.byteLength > available;
  }
}

function isAsync(payload: unknown): boolean {
  return Boolean(payload && typeof payload === 'object' && 'async' in payload && payload.async === true);
}

function isRunningAcknowledgment(response: ActionResponse): boolean {
  const payload = response.payload as { commandId?: string; status?: string } | undefined;

  return payload?.commandId === response.id && payload.status === 'running';
}

function isInside(root: string, directory: string): boolean {
  const relative = path.relative(root, directory);

  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function getCommandId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || !('commandId' in payload)) return undefined;

  return typeof payload.commandId === 'string' && payload.commandId.length > 0 ? payload.commandId : undefined;
}

function failed(request: ActionRequest, error: string): ActionResponse {
  return { id: request.id, action: request.action, success: false, error };
}
