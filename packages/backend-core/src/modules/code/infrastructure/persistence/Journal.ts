import { DeviceStore } from './DeviceStore.js';
import { finishActivity, type ActivityDetail } from '../../domain/Activity.js';
import { organize, type Organization } from '../../domain/Organization.js';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  finishSteering,
  projectSummary,
  requireCode,
  type SessionListing,
  type Task,
} from '../../domain/Session.js';
import type { CodeAttachment } from '../../domain/Attachments.js';
import type { AttachmentStore } from './AttachmentStore.js';
import { TurnArchive } from './TurnArchive.js';

const listingLimit = 1000;

export const digest = (s: string) => createHash('sha256').update(s).digest('hex');

export type TurnReceipt = {
  id: string;
  hash: string;
  attachments?: { store: AttachmentStore; files: CodeAttachment[] };
};

// No publication was armed. Keep only an exact match for read-only verification on recovery.
function retainGithubReview(task: Task) {
  const previous = task.githubFollowUpReview;
  task.githubFollowUpReview = undefined;
  if (task.github && previous && task.pushed && task.pushed === task.commitSha &&
      previous.revision === task.commitRevision && !task.mergedSha) {
    task.interruptedGithubHead = task.pushed;
    task.review = { ...previous, checks: [] };
  }
}

function interruptCheck(task: Task) {
  const attempt = task.checkAttempts?.at(-1);
  if (attempt?.outcome === 'pending' && attempt.id === task.attempt) {
    // A crash cannot tell us whether the executor already ran the command.
    attempt.outcome = 'unknown';
  }
}

function interruptPublication(task: Task) {
  task.message = 'Publication interrupted. Verify the retained checkout and remote result before continuing.';
  const turn = task.history.at(-1);
  if (turn?.activity?.status === 'running') {
    finishActivity(turn.activity, 'failed');
    turn.summary = task.message;
  }
}

export class Journal {
  readonly db!: DatabaseSync;
  readonly trusted: DeviceStore;
  readonly turns: TurnArchive;
  readonly changes = new EventEmitter();
  // A second process must win exclusive ownership before inspecting interrupted jobs.
  // Keep the lock on a separate file so a journal commit cannot accidentally release it.
  private readonly writer: DatabaseSync;
  private dataVersion = 0;

  constructor(dir: string) {
    this.writer = new DatabaseSync(join(dir, 'coordinator.db'));
    try {
      this.writer.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    } catch (error) {
      this.writer.close();
      throw new Error('Cannot acquire exclusive Code coordinator. Verify storage and the active host.', {
        cause: error,
      });
    }
    try {
      this.db = new DatabaseSync(join(dir, 'sessions.db'));
      this.initialize();
      this.trusted = new DeviceStore(this.db);
      this.turns = new TurnArchive(this.db);
      this.recover();
    } catch (error) {
      this.db?.close();
      this.writer.close();
      throw error;
    }
  }

  close() {
    this.db.close();
    this.writer.close();
  }

  private initialize() {
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS organizations(owner TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS discussions(job TEXT,op TEXT,question TEXT,answer TEXT,PRIMARY KEY(job,op));
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, updated TEXT, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS activity_details(job TEXT NOT NULL, entry TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(job,entry));
 CREATE INDEX IF NOT EXISTS owner_jobs ON jobs(owner,updated);
 CREATE INDEX IF NOT EXISTS owner_pages ON jobs(owner,updated,id);
 CREATE INDEX IF NOT EXISTS owner_related_tasks ON jobs(owner,json_extract(data,'$.parentTaskId'),id) WHERE json_extract(data,'$.parentTaskId') IS NOT NULL;
 CREATE INDEX IF NOT EXISTS owner_chat_pages ON jobs(owner,json_extract(data,'$.origin'),updated,id) WHERE json_extract(data,'$.origin') IS NOT NULL;
 CREATE TABLE IF NOT EXISTS receipts(owner TEXT, op TEXT, fingerprint TEXT, job TEXT, result TEXT, PRIMARY KEY(owner,op));
 CREATE TABLE IF NOT EXISTS events(job TEXT, seq INTEGER, state TEXT, message TEXT, PRIMARY KEY(job,seq));
 CREATE TABLE IF NOT EXISTS keys(hash TEXT PRIMARY KEY,owner TEXT,kind TEXT,expiry INTEGER,authority TEXT NOT NULL DEFAULT '');`);
    // The cache belongs to this connection. Triggers invalidate even direct writes
    // and roll back with the job. No persistent schema or snapshot migration.
    this.db.exec(`
      CREATE TEMP TABLE listings(job TEXT UNIQUE, updated TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX temp.listing_order ON listings(updated,job);
      CREATE TEMP TRIGGER listing_update AFTER UPDATE ON main.jobs
        BEGIN DELETE FROM listings WHERE job=OLD.id OR job=NEW.id; END;
      CREATE TEMP TRIGGER listing_insert AFTER INSERT ON main.jobs
        BEGIN DELETE FROM listings WHERE job=NEW.id; END;
      CREATE TEMP TRIGGER listing_delete AFTER DELETE ON main.jobs
        BEGIN DELETE FROM listings WHERE job=OLD.id; END;
    `);
    if (
      !this.db
        .prepare('PRAGMA table_info(keys)')
        .all()
        .some((column) => column.name === 'authority')
    ) {
      this.db.exec("ALTER TABLE keys ADD COLUMN authority TEXT NOT NULL DEFAULT ''");
    }
    if (
      !this.db
        .prepare('PRAGMA table_info(keys)')
        .all()
        .some((c) => c.name === 'session')
    ) {
      this.db.exec('ALTER TABLE keys ADD COLUMN session TEXT');
    }
    if (
      !this.db
        .prepare('PRAGMA table_info(keys)')
        .all()
        .some((c) => c.name === 'authenticated')
    ) {
      this.db.exec('ALTER TABLE keys ADD COLUMN authenticated INTEGER');
    }
    if (
      !this.db
        .prepare('PRAGMA table_info(keys)')
        .all()
        .some((c) => c.name === 'renewUntil')
    )
      this.db.exec('ALTER TABLE keys ADD COLUMN renewUntil INTEGER');
  }

  private recover() {
    // Single combined host. Never redispatch an uncertain command after a crash.
    for (const item of this.db
      .prepare(
        "SELECT data FROM jobs WHERE json_extract(data,'$.state') in ('running','stopping') OR (json_extract(data,'$.state')='review' AND json_extract(data,'$.pendingPublication') IS NOT NULL)",
      )
      .all()) {
      const task: Task = JSON.parse(String(item.data));
      task.state = 'blocked';
      task.question = undefined;
      if (task.compaction?.state === 'compacting') {
        task.compaction = { state: 'failed', at: new Date().toISOString() };
      }
      finishSteering(task);
      interruptCheck(task);
      if (task.pendingPublication) {
        interruptPublication(task);
        this.save(task);
        continue;
      }
      retainGithubReview(task);
      // Only an interrupted run may request a fresh snapshot. Never infer the outcome of publication.
      if (!task.github && task.base && !task.review) task.interruptedBase = task.base;
      task.queuedPrompt = undefined;
      task.queuedAttachments = undefined;
      task.queuedModel = undefined;
      task.queuedReasoningEffort = undefined;
      task.approval = undefined;
      task.message =
        task.interruptedBase || task.review
          ? 'Execution interrupted. Inspect the retained changes before continuing. Pending follow-ups were cancelled.'
          : 'Execution interrupted. Verify the checkout with the host administrator before starting a new task.';
      const last = task.history.at(-1);
      finishActivity(last?.activity, 'failed');
      if (last && !last.summary) last.summary = 'This turn was interrupted. No result was confirmed.';
      this.save(task);
    }
  }

  organization(owner: string, authorize: (id: string) => void | Task, input?: Record<string, unknown>) {
    const row = this.db.prepare('SELECT data FROM organizations WHERE owner=?').get(owner);
    const state: Organization = row ? JSON.parse(String(row.data)) : { version: 0, projects: [], items: [] };
    if (input) {
      organize(state, input, authorize);
      this.db.prepare('INSERT OR REPLACE INTO organizations VALUES(?,?)').run(owner, JSON.stringify(state));
    }
    const visible = (item: { sessionId: string }) => {
      try {
        authorize(item.sessionId);
        return true;
      } catch {
        return false;
      }
    };
    return {
      ...state,
      linkedChecks: state.linkedChecks?.every(visible) ? state.linkedChecks : undefined,
      checkBatch: state.checkBatch?.every(visible) ? state.checkBatch : undefined,
      items: state.items.filter(visible),
    };
  }

  discussion(id: string) {
    const messages = this.db
      .prepare(
        'SELECT question,answer FROM discussions WHERE job=? AND answer IS NOT NULL ORDER BY rowid DESC LIMIT 50',
      )
      .all(id)
      .reverse();
    return { messages };
  }

  get(owner: string, id: string) {
    const row = this.db.prepare('SELECT data FROM jobs WHERE owner=? AND id=?').get(owner, id);
    requireCode(row, 'Session unavailable', 404);
    return JSON.parse(String(row.data)) as Task;
  }

  related(owner: string, parent: string) {
    return this.db.prepare(
      "SELECT id FROM jobs WHERE owner=? AND json_extract(data, '$.parentTaskId')=? ORDER BY id LIMIT 16",
    ).all(owner, parent).map(row => String(row.id));
  }

  list(owner: string) {
    return this.page(owner, undefined, () => true).sessions;
  }

  private refreshListings() {
    // A separate SQLite connection cannot run this connection's temporary triggers.
    const version = Number(this.db.prepare('PRAGMA main.data_version').get()!.data_version);
    if (version !== this.dataVersion) {
      this.db.exec('DELETE FROM listings');
      this.dataVersion = version;
    }
  }

  private rememberListings(misses: SessionListing[]) {
    if (!misses.length) return;
    // A full scan must not displace the newest pages with older history on each poll.
    // Use the same timestamp and ID ordering as the session cursor, including ties.
    const cutoff = this.db
      .prepare('SELECT updated,job FROM listings ORDER BY updated DESC,job DESC LIMIT 1 OFFSET ?')
      .get(listingLimit - 1);
    const insert = this.db.prepare('INSERT INTO listings(job,updated,data) VALUES(?,?,?)');
    for (const row of misses) {
      if (
        cutoff &&
        (row.updatedAt < String(cutoff.updated) ||
          (row.updatedAt === cutoff.updated && row.id <= String(cutoff.job)))
      ) {
        break;
      }
      insert.run(row.id, row.updatedAt, JSON.stringify(row));
    }
    this.db
      .prepare(
        `DELETE FROM listings WHERE rowid IN (
          SELECT rowid FROM listings ORDER BY updated DESC,job DESC LIMIT -1 OFFSET ?
        )`,
      )
      .run(listingLimit);
  }

  page(owner: string, cursor: unknown, allowed: (task: SessionListing) => boolean, origin?: string) {
    requireCode(
      cursor === undefined ||
        (typeof cursor === 'string' &&
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\|[a-zA-Z0-9_-]{1,80}$/.test(cursor)),
      'Invalid page cursor',
    );
    const [date, id] = cursor ? cursor.split('|') : ['9999-12-31T23:59:59.999Z', '~'];
    this.refreshListings();
    const sessions: SessionListing[] = [];
    const misses: SessionListing[] = [];
    // Read a full document only on a miss. Re-evaluate access on every page,
    // including cache hits, and never return a cursor for an unauthorized row.
    const select = `SELECT l.job, coalesce(l.data,j.data) AS data FROM jobs j
      LEFT JOIN listings l ON l.job=j.id WHERE j.owner=?`;
    const order = ' AND (j.updated,j.id)<(?,?) ORDER BY j.updated DESC,j.id DESC';
    const rows =
      origin === undefined
        ? this.db.prepare(select + order).iterate(owner, date!, id!)
        : this.db
            .prepare(select + " AND json_extract(j.data,'$.origin')=?" + order)
            .iterate(owner, origin, date!, id!);
    let next: string | undefined;
    for (const row of rows) {
      const task: SessionListing = JSON.parse(String(row.data));
      if (!allowed(task)) continue;
      if (sessions.length === 100) {
        const last = sessions.at(-1)!;
        next = last.updatedAt + '|' + last.id;
        break;
      }
      if (row.job !== null) {
        sessions.push(task);
      } else {
        const entry = { ...projectSummary(task, true), owner: task.owner, policy: task.policy };
        misses.push(entry);
        sessions.push(entry);
      }
    }
    this.rememberListings(misses);
    return { sessions, next };
  }

  // Record intent before transport. Keep the last visible review until the operation
  // settles. On restart an outstanding intent is blocked rather than dispatched again.
  beginPublication(task: Task, pending: NonNullable<Task['pendingPublication']>) {
    requireCode(
      task.state === 'review' && !task.pendingPublication && pending.sha === task.commitSha,
      'Publication changed',
      409,
    );
    const updated = this.db
      .prepare(
        `UPDATE jobs SET data=? WHERE id=? AND owner=?
      AND json_extract(data,'$.version')=? AND json_extract(data,'$.pendingPublication') IS NULL
      AND EXISTS (SELECT 1 FROM receipts WHERE owner=? AND op=? AND job=? AND result IS NULL)`,
      )
      .run(
        JSON.stringify({ ...task, pendingPublication: pending }),
        task.id,
        task.owner,
        task.version,
        task.owner,
        pending.op,
        task.id,
      );
    requireCode(updated.changes === 1, 'Publication already in progress', 409);
    task.pendingPublication = pending;
  }

  activityDetail(task: Task, entry: string): ActivityDetail {
    const archived = this.turns.detail(task, entry);
    if (archived) return archived;
    requireCode(
      task.history.some((turn) => turn.activity?.entries.some((item) => item.id === entry && item.hasDetail)),
      'Detail unavailable',
      404,
    );
    const row = this.db
      .prepare('SELECT body FROM activity_details WHERE job=? AND entry=?')
      .get(task.id, entry);
    requireCode(row, 'Detail unavailable', 404);
    return JSON.parse(String(row.body));
  }

  save(
    task: Task,
    confirmedOps: string[] = [],
    preserveArchive = false,
    detail?: { entry: string; body: ActivityDetail },
    receipt?: TurnReceipt,
  ) {
    const { version, updatedAt } = task;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (receipt) {
        // A retry may only find a receipt if both the turn and its files were committed.
        this.reserve(task.owner, receipt.id, receipt.hash, task.id);
        const staged = receipt.attachments;
        if (staged) staged.store.bind(task.owner, task.id, staged.files);
      }
      task.version++;
      task.updatedAt = new Date().toISOString();
      const stored = this.turns.stage(task);
      this.db
        .prepare(
          'INSERT INTO jobs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated',
        )
        .run(task.id, task.owner, task.updatedAt, JSON.stringify(stored));
      if (detail) {
        this.db
          .prepare('INSERT INTO activity_details(job,entry,body) VALUES(?,?,?)')
          .run(task.id, detail.entry, JSON.stringify(detail.body));
      }
      if (task.history?.at(-1)?.activity?.omitted) {
        const ids = stored.history.flatMap(
          (turn) => turn.activity?.entries.filter((item) => item.hasDetail).map((item) => item.id) ?? [],
        );
        this.db
          .prepare(
            'DELETE FROM activity_details WHERE job=? AND entry NOT IN (SELECT value FROM json_each(?))',
          )
          .run(task.id, JSON.stringify(ids));
      }
      this.db
        .prepare('INSERT INTO events VALUES(?,?,?,?)')
        .run(task.id, task.version, task.state, task.message);
      if (preserveArchive) {
        const record = this.db.prepare('SELECT data FROM organizations WHERE owner=?').get(task.owner);
        if (record) {
          const organization: Organization = JSON.parse(String(record.data));
          const item = organization.items.find((entry) => entry.sessionId === task.id);
          if (item?.archivedVersion === task.version - 1) {
            item.archivedVersion = task.version;
            organization.version++;
            this.db
              .prepare('UPDATE organizations SET data=? WHERE owner=?')
              .run(JSON.stringify(organization), task.owner);
          }
        }
      }
      for (const op of confirmedOps) this.finish(task.owner, op, { version: task.version });
      this.db.exec('COMMIT');
      if (stored !== task) {
        task.history = stored.history;
        task.historyStart = stored.historyStart;
      }
    } catch (e) {
      task.version = version;
      task.updatedAt = updatedAt;
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.changes.emit(task.id, task.version);
  }

  events(id: string, after: number) {
    return this.db
      .prepare('SELECT seq,state,message FROM events WHERE job=? AND seq>? ORDER BY seq LIMIT 200')
      .all(id, after);
  }

  prior(owner: string, op: string, hash: string) {
    const row = this.db.prepare('SELECT * FROM receipts WHERE owner=? AND op=?').get(owner, op);
    if (!row) return;
    requireCode(row.fingerprint === hash, 'Request identifier already used', 409);
    return { id: String(row.job), result: row.result ? JSON.parse(String(row.result)) : undefined };
  }

  reserve(owner: string, op: string, hash: string, id: string) {
    this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,NULL)').run(owner, op, hash, id);
  }

  finish(owner: string, op: string, data: unknown) {
    this.db
      .prepare('UPDATE receipts SET result=? WHERE owner=? AND op=?')
      .run(JSON.stringify(data), owner, op);
  }

  issue(
    owner: string,
    kind: 'pair' | 'access',
    authority = '',
    session?: string,
    lifetime?: number,
    authenticatedAt?: Date,
    options: { renewalSeconds?: number; deviceId?: string } = {},
  ) {
    const { renewalSeconds = 0, deviceId } = options;
    const token =
      (kind === 'pair' ? 'pair_' : 'gc_') + randomBytes(kind === 'pair' ? 16 : 32).toString('base64url');
    const now = Date.now();
    const expiry = now + (lifetime ?? (kind === 'pair' ? 120 : 3600)) * 1000;
    const until =
      kind === 'access' && now + renewalSeconds * 1000 > expiry ? now + renewalSeconds * 1000 : null;
    this.db
      .prepare('DELETE FROM keys WHERE expiry<=? OR (owner=? AND kind=? AND kind=?)')
      .run(Date.now(), owner, kind, 'pair');
    this.db
      .prepare(
        'INSERT INTO keys(hash,owner,kind,expiry,authority,session,authenticated,renewUntil,deviceId) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        digest(token),
        owner,
        kind,
        expiry,
        authority,
        session ?? null,
        authenticatedAt?.getTime() ?? null,
        until,
        deviceId ?? null,
      );
    return { token, expiresAt: new Date(expiry).toISOString(), ...(until ? { renewable: true } : {}) };
  }

  renew(token: string, lifetime: number, enabled: boolean) {
    const now = Date.now();
    // Never change proof age, session binding or the original absolute limit.
    const row = this.db
      .prepare(
        `UPDATE keys SET expiry=CASE
      WHEN renewUntil IS NOT NULL AND ?=1 THEN MAX(expiry, MIN(renewUntil, ?)) ELSE expiry END
      WHERE hash=? AND kind='access' AND expiry>? RETURNING expiry,renewUntil`,
      )
      .get(enabled ? 1 : 0, now + lifetime * 1000, digest(token), now);
    requireCode(row, 'Reconnect to continue', 401);
    return {
      expiresAt: new Date(Number(row.expiry)).toISOString(),
      renewable: enabled && Number(row.renewUntil) > Number(row.expiry),
    };
  }

  resolve(token: string, kind: 'pair' | 'access') {
    return this.credential(token, kind).owner;
  }

  checkPair(token: string) {
    requireCode(
      this.db
        .prepare("SELECT 1 FROM keys WHERE hash=? AND kind='pair' AND expiry>?")
        .get(digest(token), Date.now()),
      'Code session expired',
      401,
    );
  }

  credential(token: string, kind: 'pair' | 'access') {
    return this.credentialByHash(digest(token), kind);
  }

  // A running job can recheck the device binding without retaining its bearer token.
  activeDevice(hash: string) {
    return this.credentialByHash(hash, 'access');
  }

  private credentialByHash(hash: string, kind: 'pair' | 'access') {
    const query =
      kind === 'pair'
        ? 'DELETE FROM keys WHERE hash=? AND kind=? AND expiry>? RETURNING owner,authority,session,authenticated,deviceId'
        : 'SELECT owner,authority,session,authenticated,deviceId FROM keys WHERE hash=? AND kind=? AND expiry>?';
    const row = this.db.prepare(query).get(hash, kind, Date.now());
    requireCode(row, 'Code session expired', 401);
    return {
      owner: String(row.owner),
      authority: String(row.authority),
      authenticatedAt: typeof row.authenticated === 'number' ? new Date(row.authenticated) : undefined,
      ...(row.deviceId ? { deviceId: String(row.deviceId) } : {}),
      session: row.session ? String(row.session) : undefined,
    };
  }

  devices(owner: string) {
    return this.db
      .prepare(
        "SELECT hash,expiry FROM keys WHERE kind='access' AND owner=? AND expiry>? AND deviceId IS NULL AND NOT EXISTS (SELECT 1 FROM code_devices WHERE origin=keys.hash AND verification IS NOT NULL AND expiry>?) ORDER BY expiry DESC",
      )
      .all(owner, Date.now(), Date.now())
      .map((row) => ({
        id: digest('paired-device/' + String(row.hash)),
        expiresAt: new Date(Number(row.expiry)).toISOString(),
      }));
  }

  disconnect(owner: string, id: string) {
    const rows = this.db.prepare("SELECT hash FROM keys WHERE kind='access' AND owner=? AND deviceId IS NULL").all(owner);
    const target = rows.find((row) => digest('paired-device/' + String(row.hash)) === id);
    requireCode(target, 'Pairing no longer active', 404);
    this.db.prepare("DELETE FROM keys WHERE hash=? AND kind='access' AND owner=?").run(target.hash, owner);
    this.trusted.cancelPending(String(target.hash));
    return String(target.hash);
  }

  revoke(token: string) {
    this.trusted.cancelPending(digest(token));
    this.db.prepare('DELETE FROM keys WHERE hash=?').run(digest(token));
  }
}
