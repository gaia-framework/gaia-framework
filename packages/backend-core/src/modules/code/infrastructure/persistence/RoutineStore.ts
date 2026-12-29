import type { DatabaseSync } from 'node:sqlite';
import { requireCode } from '../../domain/Session.js';
import type { Schedule } from '../../domain/Routine.js';

export class RoutineStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS code_schedules(owner TEXT, routine TEXT, due INTEGER, data TEXT NOT NULL, PRIMARY KEY(owner,routine));
   CREATE INDEX IF NOT EXISTS code_routine_history ON jobs(owner,json_extract(data,'$.routine.id'),json_extract(data,'$.routine.revision')) WHERE json_extract(data,'$.routine.id') IS NOT NULL;
   CREATE INDEX IF NOT EXISTS code_schedules_due ON code_schedules(due);
   CREATE TABLE IF NOT EXISTS code_schedule_ops(owner TEXT,op TEXT,fingerprint TEXT,PRIMARY KEY(owner,op));`);
  }

  // Job updates use UPSERT. Creation order keeps a late comment on an older
  // run from moving it ahead of a newly scheduled execution.
  recent(owner: string, id: string, revision: string): string[] {
    return this.db
      .prepare(
        `SELECT id FROM jobs WHERE owner=? AND json_extract(data,'$.routine.id')=?
      AND json_extract(data,'$.routine.revision')=? ORDER BY rowid DESC LIMIT 5`,
      )
      .all(owner, id, revision)
      .map((r) => String(r.id));
  }

  get(owner: string, routine: string): Schedule | undefined {
    const row = this.db
      .prepare('SELECT data FROM code_schedules WHERE owner=? AND routine=?')
      .get(owner, routine);
    if (row) return JSON.parse(String(row.data));
  }
  // A transient authority outage can leave an entire batch due. Give the rest
  // of that scan a turn before retrying it. Cursor loss on restart is safe
  // because advance() compares and consumes the exact schedule atomically.
  private cursor?: { until: number; due: number; rowId: number };

  due(now: number): Schedule[] {
    const batchSize = 20;
    const cursor = this.cursor;
    let until = cursor ? Math.min(now, cursor.until) : now;
    let rows = cursor
      ? this.db
          .prepare(
            'SELECT rowid,due,data FROM code_schedules WHERE (due,rowid)>(?,?) AND due<=? ORDER BY due,rowid LIMIT ?',
          )
          .all(cursor.due, cursor.rowId, until, batchSize)
      : [];
    if (!rows.length) {
      until = now;
      rows = this.db
        .prepare('SELECT rowid,due,data FROM code_schedules WHERE due<=? ORDER BY due,rowid LIMIT ?')
        .all(now, batchSize);
    }
    const last = rows.at(-1);
    this.cursor =
      last && rows.length === batchSize
        ? { until, due: Number(last.due), rowId: Number(last.rowid) }
        : undefined;
    return rows.map((r) => JSON.parse(String(r.data)));
  }

  busy(owner: string, id: string) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM jobs WHERE owner=? AND json_extract(data,'$.routine.id')=? AND json_extract(data,'$.state') IN ('running','stopping') LIMIT 1`,
      )
      .get(owner, id);
  }

  change(owner: string, op: string, hash: string, routine: string, input: Schedule | string) {
    const prior = this.db
      .prepare('SELECT fingerprint FROM code_schedule_ops WHERE owner=? AND op=?')
      .get(owner, op);
    if (prior) {
      requireCode(prior.fingerprint === hash, 'Request identifier already used', 409);
      return;
    }
    const existing = this.get(owner, routine);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (typeof input === 'string') {
        requireCode(existing?.id === input, 'Schedule changed', 409);
        this.remove(existing);
      } else {
        requireCode(!existing, 'Schedule already exists', 409);
        this.db
          .prepare('INSERT INTO code_schedules VALUES(?,?,?,?)')
          .run(owner, routine, input.next, JSON.stringify(input));
      }
      this.db.prepare('INSERT INTO code_schedule_ops VALUES(?,?,?)').run(owner, op, hash);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  remove(s: Schedule) {
    return (
      this.db
        .prepare('DELETE FROM code_schedules WHERE owner=? AND routine=? AND data=?')
        .run(s.owner, s.routineId, JSON.stringify(s)).changes === 1
    );
  }

  advance(s: Schedule, now: number) {
    if (s.remaining <= 1) return this.remove(s);
    const next = { ...s, remaining: s.remaining - 1, next: now + s.intervalMinutes * 60000 };
    return (
      this.db
        .prepare('UPDATE code_schedules SET due=?,data=? WHERE owner=? AND routine=? AND data=?')
        .run(next.next, JSON.stringify(next), s.owner, s.routineId, JSON.stringify(s)).changes === 1
    );
  }
}
