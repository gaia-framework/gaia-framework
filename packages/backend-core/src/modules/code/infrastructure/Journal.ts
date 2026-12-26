import { organize, type Organization } from '../domain/Organization.js';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { requireCode, type Task } from '../domain/Session.js';

export const digest = (s: string) => createHash('sha256').update(s).digest('hex');

export class Journal {
  readonly db!: DatabaseSync;
  readonly changes = new EventEmitter();
  // A second process must win exclusive ownership before inspecting interrupted jobs.
  // Keep the lock on a separate file so a journal commit cannot accidentally release it.
  private readonly writer: DatabaseSync;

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
 CREATE INDEX IF NOT EXISTS owner_jobs ON jobs(owner,updated);
 CREATE INDEX IF NOT EXISTS owner_pages ON jobs(owner,updated,id);
 CREATE INDEX IF NOT EXISTS owner_chat_pages ON jobs(owner,json_extract(data,'$.origin'),updated,id) WHERE json_extract(data,'$.origin') IS NOT NULL;
 CREATE TABLE IF NOT EXISTS receipts(owner TEXT, op TEXT, fingerprint TEXT, job TEXT, result TEXT, PRIMARY KEY(owner,op));
 CREATE TABLE IF NOT EXISTS events(job TEXT, seq INTEGER, state TEXT, message TEXT, PRIMARY KEY(job,seq));
 CREATE TABLE IF NOT EXISTS keys(hash TEXT PRIMARY KEY,owner TEXT,kind TEXT,expiry INTEGER,authority TEXT NOT NULL DEFAULT '');`);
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
      if (task.pendingPublication) {
        task.message =
          'Publication interrupted. Verify the retained checkout and remote result before continuing.';
        this.save(task);
        continue;
      }
      // Only an interrupted run may request a fresh snapshot. Never infer the outcome of publication.
      if (!task.github && task.base && !task.review) task.interruptedBase = task.base;
      task.queuedPrompt = undefined;
      task.queuedModel = undefined;
      task.message =
        task.interruptedBase || task.review
          ? 'Execution interrupted. Inspect the retained changes before continuing. Pending follow-ups were cancelled.'
          : 'Execution interrupted. Verify the checkout with the host administrator before starting a new task.';
      const last = task.history.at(-1);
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

  list(owner: string) {
    return this.page(owner, undefined, () => true).sessions;
  }

  page(owner: string, cursor: unknown, allowed: (task: Task) => boolean, origin?: string) {
    requireCode(
      cursor === undefined ||
        (typeof cursor === 'string' &&
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\|[a-zA-Z0-9_-]{1,80}$/.test(cursor)),
      'Invalid page cursor',
    );
    const [date, id] = cursor ? cursor.split('|') : ['9999-12-31T23:59:59.999Z', '~'];
    const sessions: Task[] = [];
    // Stable ordering for equal timestamps. Only ever return a cursor for an authorized row.
    const rows =
      origin === undefined
        ? this.db
            .prepare(
              'SELECT data FROM jobs WHERE owner=? AND (updated,id)<(?,?) ORDER BY updated DESC,id DESC',
            )
            .iterate(owner, date!, id!)
        : this.db
            .prepare(
              "SELECT data FROM jobs WHERE owner=? AND json_extract(data,'$.origin')=? AND (updated,id)<(?,?) ORDER BY updated DESC,id DESC",
            )
            .iterate(owner, origin, date!, id!);
    for (const row of rows) {
      const task: Task = JSON.parse(String(row.data));
      if (!allowed(task)) continue;
      if (sessions.length === 100) {
        const last = sessions.at(-1)!;
        return { sessions, next: last.updatedAt + '|' + last.id };
      }
      sessions.push(task);
    }
    return { sessions };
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

  save(task: Task, confirmedOps: string[] = [], preserveArchive = false) {
    task.version++;
    task.updatedAt = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'INSERT INTO jobs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated',
        )
        .run(task.id, task.owner, task.updatedAt, JSON.stringify(task));
      this.db
        .prepare('INSERT INTO events VALUES(?,?,?,?)')
        .run(task.id, task.version, task.state, task.message);
      if (preserveArchive) {
        const record = this.db.prepare('SELECT data FROM organizations WHERE owner=?').get(task.owner);
        if (record) {
          const organization: Organization = JSON.parse(String(record.data));
          const item = organization.items.find((entry) => entry.sessionId === task.id);
          if (item && item.archivedVersion === task.version - 1) {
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
    } catch (e) {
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
  ) {
    const token =
      (kind === 'pair' ? 'pair_' : 'gc_') + randomBytes(kind === 'pair' ? 16 : 32).toString('base64url');
    const expiry = Date.now() + (lifetime ?? (kind === 'pair' ? 120 : 3600)) * 1000;
    this.db
      .prepare('DELETE FROM keys WHERE expiry<=? OR (owner=? AND kind=? AND kind=?)')
      .run(Date.now(), owner, kind, 'pair');
    this.db
      .prepare(
        'INSERT INTO keys(hash,owner,kind,expiry,authority,session,authenticated) VALUES(?,?,?,?,?,?,?)',
      )
      .run(
        digest(token),
        owner,
        kind,
        expiry,
        authority,
        session ?? null,
        authenticatedAt?.getTime() ?? null,
      );
    return { token, expiresAt: new Date(expiry).toISOString() };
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
    const query =
      kind === 'pair'
        ? 'DELETE FROM keys WHERE hash=? AND kind=? AND expiry>? RETURNING owner,authority,session,authenticated'
        : 'SELECT owner,authority,session,authenticated FROM keys WHERE hash=? AND kind=? AND expiry>?';
    const row = this.db.prepare(query).get(digest(token), kind, Date.now());
    requireCode(row, 'Code session expired', 401);
    return {
      owner: String(row.owner),
      authority: String(row.authority),
      authenticatedAt: typeof row.authenticated === 'number' ? new Date(row.authenticated) : undefined,
      session: row.session ? String(row.session) : undefined,
    };
  }

  devices(owner: string) {
    return this.db
      .prepare(
        "SELECT hash,expiry FROM keys WHERE kind='access' AND owner=? AND expiry>? ORDER BY expiry DESC",
      )
      .all(owner, Date.now())
      .map((row) => ({
        id: digest('paired-device/' + String(row.hash)),
        expiresAt: new Date(Number(row.expiry)).toISOString(),
      }));
  }

  disconnect(owner: string, id: string) {
    const rows = this.db.prepare("SELECT hash FROM keys WHERE kind='access' AND owner=?").all(owner);
    const target = rows.find((row) => digest('paired-device/' + String(row.hash)) === id);
    requireCode(target, 'Pairing no longer active', 404);
    this.db.prepare("DELETE FROM keys WHERE hash=? AND kind='access' AND owner=?").run(target.hash, owner);
    return String(target.hash);
  }

  revoke(token: string) {
    this.db.prepare('DELETE FROM keys WHERE hash=?').run(digest(token));
  }
}
