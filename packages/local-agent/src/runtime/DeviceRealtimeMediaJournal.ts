import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

interface RealtimeMediaControlRecord {
  version: 1;
  sessionId: string;
  revision: number;
  controlHash?: string;
  expiresAt: string;
  observedAt: string;
}

export type RealtimeMediaControlClaim = "claimed" | "replayed" | "conflict";

export class DeviceRealtimeMediaJournal {
  constructor(
    private readonly storageDirectory: string,
    private readonly retentionMs: number,
  ) {
    if (!path.isAbsolute(storageDirectory)) throw new Error("Realtime-media journal directory must be absolute");
    if (retentionMs < 10_000 || retentionMs > 10 * 60_000) throw new Error("Realtime-media journal retention is invalid");
    fs.mkdirSync(storageDirectory, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") fs.chmodSync(storageDirectory, 0o700);
    this.prune();
  }

  claim(sessionId: string, revision: number, controlHash: string): RealtimeMediaControlClaim {
    validateIdentity(sessionId, revision, controlHash);
    const existing = this.read(sessionId);
    if (existing) return existing.controlHash === controlHash && existing.revision === revision ? "replayed" : "conflict";
    const now = new Date();
    const record: RealtimeMediaControlRecord = {
      version: 1,
      sessionId,
      revision,
      controlHash,
      observedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.retentionMs).toISOString(),
    };
    try {
      writeExclusive(this.filePath(sessionId), record);
      return "claimed";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const concurrent = this.read(sessionId);
      return concurrent?.controlHash === controlHash && concurrent.revision === revision ? "replayed" : "conflict";
    }
  }

  rememberStop(sessionId: string, revision: number): void {
    validateIdentity(sessionId, revision);
    const existing = this.read(sessionId);
    if (existing && existing.revision > revision) return;
    const now = new Date();
    writeAtomic(this.filePath(sessionId), {
      version: 1,
      sessionId,
      revision,
      controlHash: existing?.controlHash,
      observedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.retentionMs).toISOString(),
    });
    this.prune();
  }

  private read(sessionId: string): RealtimeMediaControlRecord | undefined {
    const filePath = this.filePath(sessionId);
    if (!fs.existsSync(filePath)) return undefined;
    try {
      const record = parseRecord(fs.readFileSync(filePath, "utf8"), sessionId);
      if (Date.parse(record.expiresAt) <= Date.now()) {
        fs.rmSync(filePath, { force: true });
        return undefined;
      }
      return record;
    } catch {
      fs.rmSync(filePath, { force: true });
      throw new Error("Malformed realtime-media journal record was removed");
    }
  }

  private prune(): void {
    const now = Date.now();
    const active: Array<{ path: string; observedAt: number }> = [];
    for (const entry of fs.readdirSync(this.storageDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const filePath = path.join(this.storageDirectory, entry.name);
      try {
        const value = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<RealtimeMediaControlRecord>;
        const expiresAt = Date.parse(value.expiresAt ?? "");
        const observedAt = Date.parse(value.observedAt ?? "");
        if (!Number.isFinite(expiresAt) || !Number.isFinite(observedAt) || expiresAt <= now) fs.rmSync(filePath, { force: true });
        else active.push({ path: filePath, observedAt });
      } catch {
        fs.rmSync(filePath, { force: true });
      }
    }
    active.sort((left, right) => right.observedAt - left.observedAt);
    active.slice(256).forEach(record => fs.rmSync(record.path, { force: true }));
  }

  private filePath(sessionId: string): string {
    return path.join(this.storageDirectory, `${createHash("sha256").update(sessionId).digest("hex")}.json`);
  }
}

function validateIdentity(sessionId: string, revision: number, controlHash?: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId)) throw new Error("Realtime-media session ID is invalid");
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Realtime-media revision is invalid");
  if (controlHash !== undefined && !/^[a-f0-9]{64}$/i.test(controlHash)) throw new Error("Realtime-media control hash is invalid");
}

function parseRecord(value: string, sessionId: string): RealtimeMediaControlRecord {
  const record = JSON.parse(value) as Partial<RealtimeMediaControlRecord>;
  if (record.version !== 1 || record.sessionId !== sessionId || !Number.isSafeInteger(record.revision)
    || (record.controlHash !== undefined && !/^[a-f0-9]{64}$/i.test(record.controlHash))
    || !Number.isFinite(Date.parse(record.expiresAt ?? "")) || !Number.isFinite(Date.parse(record.observedAt ?? ""))) {
    throw new Error("invalid record");
  }
  return record as RealtimeMediaControlRecord;
}

function writeExclusive(filePath: string, record: RealtimeMediaControlRecord): void {
  fs.writeFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
}

function writeAtomic(filePath: string, record: RealtimeMediaControlRecord): void {
  const temporary = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, filePath);
  if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
}
