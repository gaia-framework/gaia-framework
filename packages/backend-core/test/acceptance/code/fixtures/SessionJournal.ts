import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { CodeReview } from '../../../../src/modules/code/domain/CodeProfile.js';

type State = 'running' | 'review' | 'blocked' | 'approval' | 'stopped';

interface Row {
  id: string;
  owner: string;
  chat: string;
  target: string;
  version: number;
  state: State;
  evidence: string | null;
  pending: string | null;
  conversation: string;
}

export type Admission = {
  owner: string;
  chat: string;
  target: string;
  requestId: string;
  prompt: string;
  followUp?: { id: string; version: number };
};

/** Single-machine acceptance adapter. The checkout lease is independent of a UI connection. */
export class SessionJournal {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY, owner TEXT, chat TEXT, target TEXT, version INTEGER,
        state TEXT, evidence TEXT, pending TEXT, conversation TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS admissions(
        owner TEXT, request TEXT, payload TEXT, session TEXT REFERENCES sessions(id),
        PRIMARY KEY(owner,request)
      );`);
  }

  read(owner: string, id: string): Row {
    const row = this.db.prepare('SELECT * FROM sessions WHERE owner=? AND id=?').get(owner, id);
    if (!row) throw new Error('Unknown session');
    return row as unknown as Row;
  }

  admit(input: Admission) {
    const { owner, chat, target, requestId, prompt, followUp } = input;
    if (!owner || !chat || !requestId || !target || !prompt.trim()) throw new Error('Invalid task');
    const payload = JSON.stringify([chat, target, prompt, followUp?.id, followUp?.version]);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const receipt = this.db
        .prepare('SELECT payload,session FROM admissions WHERE owner=? AND request=?')
        .get(owner, requestId);
      const id = receipt ? String(receipt.session) : (followUp?.id ?? randomUUID());
      if (receipt) {
        if (receipt.payload !== payload) throw new Error('Request conflict');
      } else {
        if (followUp) {
          const result = this.db
            .prepare(
              `UPDATE sessions SET state='running', version=version+1, evidence=NULL
            WHERE id=? AND owner=? AND chat=? AND target=? AND version=? AND state='review'`,
            )
            .run(id, owner, chat, target, followUp.version);
          if (result.changes !== 1) throw new Error('Stale or busy');
        } else {
          this.db
            .prepare("INSERT INTO sessions VALUES(?,?,?,?,1,'running',NULL,NULL,?)")
            .run(id, owner, chat, target, randomUUID());
        }
        this.db.prepare('INSERT INTO admissions VALUES(?,?,?,?)').run(owner, requestId, payload, id);
      }
      const session = this.read(owner, id);
      this.db.exec('COMMIT');
      return { session, start: !receipt };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  settle(row: Row, result: CodeReview | 'unknown' | 'stopped' | { approval: string }) {
    const waiting = typeof result === 'object' && 'approval' in result;
    let state = 'review';
    if (waiting) state = 'approval';
    else if (result === 'unknown') state = 'blocked';
    else if (result === 'stopped') state = 'stopped';
    const updated = this.db
      .prepare(
        `UPDATE sessions SET version=version+1,state=?,evidence=?,pending=?
      WHERE id=? AND owner=? AND version=? AND state='running'`,
      )
      .run(
        state,
        state === 'review' ? JSON.stringify(result) : null,
        waiting ? result.approval : null,
        row.id,
        row.owner,
        row.version,
      );
    if (updated.changes !== 1) throw new Error('Stale completion');
    return this.read(row.owner, row.id);
  }

  deny(row: Row, approval: string) {
    const updated = this.db
      .prepare(
        `UPDATE sessions SET version=version+1,state='stopped',pending=NULL
      WHERE id=? AND owner=? AND version=? AND state='approval' AND pending=?`,
      )
      .run(row.id, row.owner, row.version, approval);
    if (updated.changes !== 1) throw new Error('Stale decision');
  }

  close() {
    this.db.close();
  }
}
