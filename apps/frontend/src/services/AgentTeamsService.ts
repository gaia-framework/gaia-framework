import { ApiClientError, type AgentTeamsClient, type TeamAssignment, type TeamBoard, type TeamDecision,
  type TeamEdit, type TeamEvent, type TeamPlan, type TeamPresetSpec } from '@gaia-framework/browser-sdk';
import type { SubagentFollowUpScope } from './PendingSubagentFollowUps';

export type BoardCommand =
  | { kind: 'create'; body: TeamPlan }
  | { kind: 'edit'; body: TeamEdit }
  | { kind: 'assign'; task: string; body: TeamAssignment }
  | { kind: 'decide'; task: string; body: TeamDecision };

export type PresetCommand =
  | { kind: 'createPreset'; body: TeamPresetSpec }
  | { kind: 'updatePreset'; id: string; body: TeamPresetSpec & { expectedRevision: number } }
  | { kind: 'deletePreset'; id: string; expectedRevision: number };

interface Operation {
  root?: string;
  key: string;
  command: BoardCommand | PresetCommand;
}

export interface BoardHistory {
  board: TeamBoard;
  events: TeamEvent[];
  truncated: boolean;
}

const storageError = () => new Error('Could not verify the original team request. Check session storage before retrying.');
const presetCommands = new Set(['createPreset', 'updatePreset', 'deletePreset']);
const boardCommands = new Set(['create', 'edit', 'assign', 'decide']);

/** Scope each uncertain write to its original account, endpoint, tab and root. Never infer a new target from navigation. */
export class AgentTeamsService {
  private readonly local = new Map<string, Operation>();
  private protocol?: { expires: number; promise: Promise<boolean> };

  constructor(readonly client: AgentTeamsClient, private readonly scope?: SubagentFollowUpScope) {}

  /** Older Live servers strictly reject an unknown capability, even when set to false. */
  supportsLiveProtocol(): Promise<boolean> {
    if (this.protocol && this.protocol.expires > Date.now()) return this.protocol.promise;
    const promise = this.client.capabilities({ signal: AbortSignal.timeout(1500) })
      .then(result => typeof result.enabled === 'boolean' && Array.isArray(result.presets))
      .catch(() => false);
    this.protocol = { expires: Date.now() + 60_000, promise };
    return promise;
  }

  private storageKey(root?: string) {
    return 'gaia.pendingTeam.v1:' + JSON.stringify([this.scope?.endpoint, this.scope?.userId, root]);
  }

  private read(root?: string): Operation | undefined {
    const id = this.storageKey(root);
    if (!this.scope) return this.local.get(id);
    if (!this.scope.userId) throw new Error('Sign in to manage the team.');
    try {
      const raw = sessionStorage.getItem(id);
      if (raw === null) return;
      const saved = JSON.parse(raw);
      if (!saved || saved.id !== id || saved.operation?.root !== root || typeof saved.operation?.key !== 'string'
        || !(root ? boardCommands : presetCommands).has(saved.operation.command?.kind)) throw storageError();
      return saved.operation;
    } catch {
      throw storageError();
    }
  }

  pending(root?: string) {
    try { return this.read(root)?.command.kind; }
    catch { return undefined; }
  }

  submit(root: string, command: BoardCommand) {
    return this.start({ root, command, key: crypto.randomUUID() });
  }

  savePreset(command: PresetCommand) {
    return this.start({ command, key: crypto.randomUUID() });
  }

  async recover(root?: string) {
    const operation = this.read(root);
    if (operation) return this.execute(operation, true);
  }

  private async start(operation: Operation) {
    const id = this.storageKey(operation.root);
    if (this.read(operation.root)) throw new Error('Recover the previous request before making another change.');
    if (this.scope) {
      try { sessionStorage.setItem(id, JSON.stringify({ id, operation })); }
      catch { throw storageError(); }
    } else this.local.set(id, structuredClone(operation));
    return this.execute(operation, false);
  }

  private clear(operation: Operation) {
    if (this.read(operation.root)?.key !== operation.key) return;
    const id = this.storageKey(operation.root);
    if (this.scope) sessionStorage.removeItem(id);
    else this.local.delete(id);
  }

  private async execute(operation: Operation, replay: boolean) {
    try {
      const result = await this.dispatch(operation);
      this.clear(operation);
      return result;
    } catch (error) {
      // A revision conflict is definitive. Keep the exact payload on network loss or transient server errors.
      if (error instanceof ApiClientError && error.status && error.status >= 400 && error.status < 500
        && ![408, 429].includes(error.status) && !error.retryable && (!replay || error.status === 409)) this.clear(operation);
      throw error;
    }
  }

  private dispatch({ root, key, command }: Operation) {
    const options = { idempotencyKey: key };
    switch (command.kind) {
      case 'createPreset': return this.client.createPreset(command.body, options);
      case 'updatePreset': return this.client.updatePreset(command.id, command.body, options);
      case 'deletePreset': return this.client.deletePreset(command.id, command.expectedRevision, options);
    }
    if (!root) throw storageError();
    switch (command.kind) {
      case 'create': return this.client.create(root, command.body, options);
      case 'edit': return this.client.edit(root, command.body, options);
      case 'assign': return this.client.assign(root, command.task, command.body, options);
      case 'decide': return this.client.decide(root, command.task, command.body, options);
    }
  }

  async history(root: string, signal: AbortSignal, previous?: BoardHistory): Promise<BoardHistory> {
    const board = await this.client.get(root, { signal });
    if (board.rootRunId !== root) throw new Error('This plan belongs to another Run.');
    const retained = previous?.board.rootRunId === root ? previous : undefined;
    if (retained && retained.board.sequence > board.sequence) return retained;
    const events = new Map(retained?.events.map(event => [event.sequence, event]));
    let after = retained?.board.sequence ?? 0;
    while (after < board.sequence) {
      let page;
      try {
        page = await this.client.events(root, { after, limit: 50, signal }); // NOSONAR -- pagination depends on the previous page.
      } catch (error) {
        if (error instanceof ApiClientError && (error.status === 410 || error.code === 'team_cursor_expired'))
          return this.resetHistory(root, signal);
        throw error;
      }
      for (const event of page.items) if (event.sequence <= board.sequence) events.set(event.sequence, event);
      const start = after;
      while (events.has(after + 1)) after++;
      if (start === after || (page.nextCursor === undefined && after < board.sequence)) return this.resetHistory(root, signal);
    }
    return { board, events: Array.from(events.values()).sort((a, b) => a.sequence - b.sequence), truncated: !!retained?.truncated };
  }

  private async resetHistory(root: string, signal: AbortSignal): Promise<BoardHistory> {
    const board = await this.client.get(root, { signal });
    if (board.rootRunId !== root) throw new Error('This plan belongs to another Run.');
    return { board, events: [], truncated: true };
  }
}
