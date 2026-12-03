import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, opendir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';

export interface CommandRecord {
  version: 1;
  id: string;
  requestHash: string;
  status: 'started' | 'completed';
  response?: ActionResponse;
}

export interface CommandJournalDurability {
  syncDirectory(directory: string): Promise<void>;
}

const damagedClaim = Symbol('unreadable command claim');

export class CommandJournal {
  private readonly guiReceiptWaiters = new Map<string, { requestHash: string; wake(): void }>();
  private lastSyncedWheel?: { id: string; requestHash: string; response?: ActionResponse };

  /** Only the original response object after both syncs can attest to this exact write. */
  committedWheelHash(response: ActionResponse): string | undefined {
    const wheel = this.lastSyncedWheel;
    return wheel && wheel.response === response && wheel.id === response.id ? wheel.requestHash : undefined;
  }
  private readonly active = new Map<string, {
    requestHash: string;
    result: Promise<ActionResponse>;
    started: Promise<void>;
  }>();

  constructor(private readonly directory: string, private readonly durability?: CommandJournalDurability) {}

  private guiActivityHistory = false;

  /** Existing generations without the original activity marker retain unknown history. Never inspect private command results here. */
  async openGuiActivityHistory(): Promise<void> {
    if (!this.durability) throw new Error('Durable workspace activity storage required');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const marker = path.join(this.directory, 'gui-activity-v1');
    if (!await this.hasMarker(marker)) {
      const entries = await opendir(this.directory);
      try {
        if (await entries.read()) return;
      } finally {
        await entries.close();
      }
      await this.createMarker(marker);
    }
    this.guiActivityHistory = true;
  }

  async recordUncontainedActivity(): Promise<void> {
    if (this.guiActivityHistory) await this.createMarker(path.join(this.directory, 'gui-uncontained-v1'));
  }

  async inspectGuiActivity(): Promise<'settled' | 'activity_unresolved' | 'uncontained_activity' | 'activity_history_unavailable'> {
    if (!this.guiActivityHistory) return 'activity_history_unavailable';
    if (this.active.size) return 'activity_unresolved';
    if (await this.hasMarker(path.join(this.directory, 'gui-uncontained-v1'))) return 'uncontained_activity';
    return this.active.size ? 'activity_unresolved' : 'settled';
  }

  private async hasMarker(file: string): Promise<boolean> {
    try {
      if (await readFile(file, 'utf8') !== '1\n') throw new Error('Invalid workspace activity marker');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return false;
    }
  }

  private async createMarker(file: string): Promise<void> {
    let created = false;
    let handle;
    try {
      handle = await open(file, 'wx', 0o600);
      created = true;
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !await this.hasMarker(file)) throw error;
      // Another admission may still be syncing its new marker.
      handle = await open(file, 'r');
    }
    try {
      if (created) await handle.writeFile('1\n');
      await handle.sync();
    } finally { await handle.close(); }
    await this.durability!.syncDirectory(this.directory);
  }

  async loadWorkingDirectory(): Promise<string | undefined> {
    try {
      const value: unknown = JSON.parse(await readFile(path.join(this.directory, 'working-directory.json'), 'utf8'));

      if (typeof value !== 'string') throw new Error('Invalid saved workspace directory');

      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async saveWorkingDirectory(directory: string): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const target = path.join(this.directory, 'working-directory.json');
    const temporary = `${target}.${randomUUID()}.tmp`;
    const file = await open(temporary, 'wx');

    try {
      try {
        await file.writeFile(JSON.stringify(directory));
        await file.sync();
      } finally { await file.close(); }
      await rename(temporary, target);
      if (this.durability) await this.durability.syncDirectory(this.directory);
    } finally { await unlink(temporary).catch(() => undefined); }
  }

  /** An exclusive link competes with executeClaimed's exclusive create. A started command always keeps its original record. */
  async cancelUndeliveredInput(id: string, requestHash: string, action: string): Promise<void> {
    if (!this.durability || !/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(requestHash)
      || !['gui_move', 'gui_click', 'gui_double_click', 'gui_drag', 'gui_scroll', 'gui_type', 'gui_keypress'].includes(action)) {
      throw new Error('Invalid desktop input cancellation');
    }
    const target = this.filename(id);
    const temporary = target + '.' + randomUUID() + '.tmp';
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = await open(temporary, 'wx', 0o600);
    try {
      const record: CommandRecord = { version: 1, id, requestHash, status: 'completed',
        response: { id, action, success: false, error: 'gui_input_cancelled_before_execution' } };
      try {
        await file.writeFile(JSON.stringify(record));
        await file.sync();
      } finally { await file.close(); }
      try { await link(temporary, target); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      await this.durability.syncDirectory(this.directory);
      this.wakeGuiReceipt(id, requestHash);
    } finally { await unlink(temporary); }
  }

  async inspect(id: string): Promise<{
    commandId: string;
    status: 'running' | 'completed' | 'outcome_unknown' | 'not_found';
    response?: ActionResponse;
    requestHash?: string;
  }> {
    const record = await this.read(id);

    if (!record) return { commandId: id, status: 'not_found' };
    if (record === damagedClaim) return { commandId: id, status: 'outcome_unknown' };

    const status = record.status === 'completed'
      ? 'completed'
      : this.active.has(id) ? 'running' : 'outcome_unknown';

    return { commandId: id, status, response: record.response, requestHash: record.requestHash };
  }

  get supportsGuiReceiptWait(): boolean { return !!this.durability; }

  /** Observe the exact journal across a race with wheel admission. The waiter cannot create or start a command. */
  async inspectGuiReceipt(id: string, requestHash: string): ReturnType<CommandJournal['inspect']> {
    if (!this.durability || !/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(requestHash)) {
      return this.inspect(id);
    }
    // A single owner can have one admitted input. Bound even malformed or overlapping status traffic.
    if (this.guiReceiptWaiters.size >= 8 || this.guiReceiptWaiters.has(id)) {
      return { commandId: id, status: 'outcome_unknown' as const, requestHash };
    }
    let wake!: () => void;
    const changed = new Promise<void>(resolve => { wake = resolve; });
    this.guiReceiptWaiters.set(id, { requestHash, wake });
    const timer = setTimeout(wake, 250);
    try {
      let state = await this.inspect(id);
      if ((state.requestHash && state.requestHash !== requestHash) || state.status === 'outcome_unknown') return state;
      if (state.status !== 'completed' || this.active.has(id)) {
        await changed;
        // Read the file again after notification; a workload reply is never the receipt.
        state = await this.inspect(id);
      }
      if (state.status === 'completed' && state.requestHash === requestHash) {
        if (this.active.has(id)) return { commandId: id, status: 'running' as const, requestHash };
        // A restarted writer can see a rename from before its directory-sync barrier.
        if (this.lastSyncedWheel?.id !== id || this.lastSyncedWheel.requestHash !== requestHash) {
          await this.durability.syncDirectory(this.directory);
        }
      }
      return state;
    } finally {
      clearTimeout(timer);
      this.guiReceiptWaiters.delete(id);
    }
  }

  private wakeGuiReceipt(id: string, requestHash: string): void {
    const waiter = this.guiReceiptWaiters.get(id);
    if (waiter?.requestHash === requestHash) waiter.wake();
  }

  execute(request: ActionRequest, operation: () => Promise<ActionResponse>): Promise<ActionResponse> {
    const requestHash = hashRequest(request);
    const active = this.active.get(request.id);

    if (active) {
      return active.requestHash === requestHash
        ? active.result
        : Promise.resolve(failure(request, 'command_id_conflict'));
    }

    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const result = this.executeClaimed(request, requestHash, operation, markStarted)
      .finally(() => {
        this.active.delete(request.id);
        this.wakeGuiReceipt(request.id, requestHash);
      });
    this.active.set(request.id, { requestHash, result, started });

    return result;
  }

  async start(request: ActionRequest, operation: () => Promise<ActionResponse>): Promise<ActionResponse> {
    const result = this.execute(request, operation);
    const active = this.active.get(request.id);

    if (active?.requestHash !== hashRequest(request)) return result;

    // Keep background failures observed; the persisted claim remains uncertain.
    void result.catch(() => console.error('Asynchronous workspace command persistence failed'));

    return Promise.race([
      result,
      active.started.then(() => ({
        id: request.id,
        action: request.action,
        success: true,
        payload: { commandId: request.id, status: 'running' },
      })),
    ]);
  }

  private async executeClaimed(
    request: ActionRequest,
    requestHash: string,
    operation: () => Promise<ActionResponse>,
    markStarted: () => void,
  ): Promise<ActionResponse> {
    const existing = await this.read(request.id);

    if (existing) return this.replay(request, requestHash, existing);

    await mkdir(this.directory, { recursive: true, mode: 0o700 });

    try {
      const file = await open(this.filename(request.id), 'wx', 0o600);

      try {
        await file.writeFile(JSON.stringify({ version: 1, id: request.id, requestHash, status: 'started' }));
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;

      const claimed = await this.read(request.id);

      if (!claimed) throw new Error('Command claim was not readable');

      return this.replay(request, requestHash, claimed);
    }

    if (this.durability) await this.durability.syncDirectory(this.directory);
    markStarted();

    return this.complete(request, requestHash, operation);
  }

  private replay(request: ActionRequest, requestHash: string, record: CommandRecord | typeof damagedClaim): ActionResponse {
    if (record === damagedClaim) return failure(request, 'command_outcome_unknown');
    if (record.requestHash !== requestHash) {
      return failure(request, 'command_id_conflict');
    }

    if (record.status === 'completed' && record.response) return record.response;

    return failure(request, 'command_outcome_unknown');
  }

  private async complete(
    request: ActionRequest,
    requestHash: string,
    operation: () => Promise<ActionResponse>,
  ): Promise<ActionResponse> {
    // An exception or interrupted write deliberately leaves the claim uncertain.
    const response = await operation();
    const record: CommandRecord = { version: 1, id: request.id, requestHash, status: 'completed', response };
    // Snapshot the exact bytes before awaiting I/O. The fast path only attests to the v1 fixed wheel result.
    const bytes = JSON.stringify(record);
    const attested = this.durability && request.action === 'gui_scroll'
      && successfulWheel(JSON.parse(bytes).response, request.id);
    const temporary = `${this.filename(request.id)}.${randomUUID()}.tmp`;
    const file = await open(temporary, 'wx', 0o600);

    try {
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally { await file.close(); }
      await rename(temporary, this.filename(request.id));
      if (this.durability) await this.durability.syncDirectory(this.directory);
      if (this.durability && request.action === 'gui_scroll') this.lastSyncedWheel = { id: request.id, requestHash, ...(attested ? { response } : {}) };
    } finally {
      await unlink(temporary).catch(() => undefined);
    }

    return response;
  }

  private async read(id: string): Promise<CommandRecord | typeof damagedClaim | undefined> {
    let bytes: string;
    try {
      bytes = await readFile(this.filename(id), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    // ENOSPC or a crash can interrupt the first exclusive write. Its filename still
    // fences this id. A later writer cannot treat damaged bytes as permission to run.
    let record: CommandRecord;
    try { record = JSON.parse(bytes) as CommandRecord; }
    catch { return damagedClaim; }
    if (record?.version !== 1 || record.id !== id || !/^[a-f0-9]{64}$/.test(record.requestHash) ||
        !['started', 'completed'].includes(record.status) || (record.status === 'completed' &&
          (record.response?.id !== id || typeof record.response.success !== 'boolean'))) {
      return damagedClaim;
    }

    return record;
  }

  private filename(id: string): string {
    return path.join(this.directory, `${hash(id)}.json`);
  }
}

function successfulWheel(response: ActionResponse, commandId: string): boolean {
  const payload = response.payload;
  return response.id === commandId && response.action === 'gui_scroll' && response.success === true
    && Object.keys(response).every(key => ['id', 'action', 'success', 'payload'].includes(key))
    && typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    && Object.keys(payload).length === 1 && 'exitCode' in payload && payload.exitCode === 0;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hashRequest(request: ActionRequest): string {
  return hash(JSON.stringify(canonicalize({ action: request.action, payload: request.payload ?? null })));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonicalize(item)]));
}

function failure(request: ActionRequest, error: string): ActionResponse {
  return { id: request.id, action: request.action, success: false, error };
}
