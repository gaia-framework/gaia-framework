import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { ActionResponse } from "@gaia-framework/action-executor-core";

const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_MAXIMUM_TERMINAL_RECORDS = 1_000;
const DEFAULT_MAXIMUM_RESULT_BYTES = 1 * 1_024 * 1_024;

interface CommandJournalRecord {
  version: 1;
  commandId: string;
  commandHash: string;
  state: "claimed" | "completed" | "canceled";
  claimedAt: string;
  completedAt?: string;
  response?: ActionResponse;
}

export type DeviceCommandClaimResult =
  | { status: "claimed" }
  | { status: "terminal"; response: ActionResponse }
  | { status: "outcome_unknown" }
  | { status: "conflict" };

export type DeviceCommandCancellationResult =
  | { status: "applied" }
  | { status: "already_terminal" }
  | { status: "conflict" };

export interface DeviceCommandJournalOptions {
  storageDirectory: string;
  retentionMs?: number;
  maximumTerminalRecords?: number;
  maximumResultBytes?: number;
}

export class DeviceCommandJournal {
  private readonly retentionMs: number;
  private readonly maximumTerminalRecords: number;
  private readonly maximumResultBytes: number;

  constructor(private readonly options: DeviceCommandJournalOptions) {
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
    this.maximumTerminalRecords = options.maximumTerminalRecords ?? DEFAULT_MAXIMUM_TERMINAL_RECORDS;
    this.maximumResultBytes = options.maximumResultBytes ?? DEFAULT_MAXIMUM_RESULT_BYTES;
    if (!path.isAbsolute(options.storageDirectory)) throw new Error("Device command journal directory must be absolute");
    if (this.retentionMs < 60_000 || this.retentionMs > 7 * DEFAULT_RETENTION_MS) throw new Error("Device command retention is invalid");
    if (this.maximumTerminalRecords < 1 || this.maximumTerminalRecords > 10_000) throw new Error("Device command journal record limit is invalid");
    if (this.maximumResultBytes < 1_024 || this.maximumResultBytes > 8 * 1_024 * 1_024) throw new Error("Device command result limit is invalid");
    ensureSecureDirectory(options.storageDirectory);
    this.prune();
  }

  claim(commandId: string, commandHash: string): DeviceCommandClaimResult {
    validateCommandIdentity(commandId, commandHash);
    const record = this.read(commandId);
    if (record) return classifyExisting(record, commandHash);
    const now = new Date().toISOString();
    try {
      writeExclusive(this.filePath(commandId), {
        version: 1,
        commandId,
        commandHash,
        state: "claimed",
        claimedAt: now,
      });
      return { status: "claimed" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const concurrent = this.read(commandId);
      if (!concurrent) throw new Error("Device command claim disappeared during a concurrent write");
      return classifyExisting(concurrent, commandHash);
    }
  }

  complete(commandId: string, commandHash: string, response: ActionResponse): ActionResponse {
    validateCommandIdentity(commandId, commandHash);
    const existing = this.read(commandId);
    if (existing?.commandHash !== commandHash) throw new Error("Device command completion does not match its claim");
    if ((existing.state === "completed" || existing.state === "canceled") && existing.response) return existing.response;
    const bounded = boundResponse(response, this.maximumResultBytes);
    writeAtomic(this.filePath(commandId), {
      ...existing,
      state: "completed",
      completedAt: new Date().toISOString(),
      response: bounded,
    });
    this.prune();
    return bounded;
  }

  cancel(commandId: string, commandHash: string): DeviceCommandCancellationResult {
    validateCommandIdentity(commandId, commandHash);
    const existing = this.read(commandId);
    if (existing?.commandHash !== undefined && existing.commandHash !== commandHash) return { status: "conflict" };
    if (existing?.state === "completed" || existing?.state === "canceled") return { status: "already_terminal" };
    const now = new Date().toISOString();
    const response: ActionResponse = {
      id: commandId,
      action: "command_canceled",
      success: false,
      error: "Command was canceled before completion",
    };
    const record: CommandJournalRecord = {
      version: 1,
      commandId,
      commandHash,
      state: "canceled",
      claimedAt: existing?.claimedAt ?? now,
      completedAt: now,
      response,
    };
    if (existing) writeAtomic(this.filePath(commandId), record);
    else {
      try {
        writeExclusive(this.filePath(commandId), record);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        return this.cancel(commandId, commandHash);
      }
    }
    this.prune();
    return { status: "applied" };
  }

  private read(commandId: string): CommandJournalRecord | undefined {
    const filePath = this.filePath(commandId);
    if (!fs.existsSync(filePath)) return undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<CommandJournalRecord>;
      if (parsed.version !== 1 || parsed.commandId !== commandId || typeof parsed.commandHash !== "string"
        || (parsed.state !== "claimed" && parsed.state !== "completed" && parsed.state !== "canceled") || typeof parsed.claimedAt !== "string") {
        throw new Error("invalid record");
      }
      return parsed as CommandJournalRecord;
    } catch {
      fs.rmSync(filePath, { force: true });
      throw new Error("Malformed device command journal record was removed");
    }
  }

  private prune(): void {
    const now = Date.now();
    const terminal: Array<{ path: string; completedAt: number }> = [];
    for (const entry of fs.readdirSync(this.options.storageDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const filePath = path.join(this.options.storageDirectory, entry.name);
      try {
        const record = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<CommandJournalRecord>;
        const timestamp = Date.parse(record.completedAt ?? record.claimedAt ?? "");
        if (!Number.isFinite(timestamp) || now - timestamp > this.retentionMs) {
          fs.rmSync(filePath, { force: true });
          continue;
        }
        if (record.state === "completed" || record.state === "canceled") terminal.push({ path: filePath, completedAt: timestamp });
      } catch {
        fs.rmSync(filePath, { force: true });
      }
    }
    terminal.sort((a, b) => b.completedAt - a.completedAt);
    terminal.slice(this.maximumTerminalRecords).forEach(record => fs.rmSync(record.path, { force: true }));
  }

  private filePath(commandId: string): string {
    return path.join(this.options.storageDirectory, `${createHash("sha256").update(commandId).digest("hex")}.json`);
  }
}

function classifyExisting(record: CommandJournalRecord, commandHash: string): DeviceCommandClaimResult {
  if (record.commandHash !== commandHash) return { status: "conflict" };
  if ((record.state === "completed" || record.state === "canceled") && record.response) return { status: "terminal", response: record.response };
  return { status: "outcome_unknown" };
}

function boundResponse(response: ActionResponse, maximumBytes: number): ActionResponse {
  const encoded = Buffer.from(JSON.stringify(response));
  if (encoded.byteLength <= maximumBytes) return JSON.parse(encoded.toString("utf8")) as ActionResponse;
  return {
    id: response.id,
    action: response.action,
    success: false,
    error: "Device command result exceeded the local journal limit",
  };
}

function validateCommandIdentity(commandId: string, commandHash: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(commandId)) throw new Error("Device command ID is invalid");
  if (!/^[a-f0-9]{64}$/i.test(commandHash)) throw new Error("Device command hash is invalid");
}

function ensureSecureDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(directory, 0o700);
}

function writeExclusive(filePath: string, record: CommandJournalRecord): void {
  fs.writeFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
}

function writeAtomic(filePath: string, record: CommandJournalRecord): void {
  const temporary = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, filePath);
  if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
}
