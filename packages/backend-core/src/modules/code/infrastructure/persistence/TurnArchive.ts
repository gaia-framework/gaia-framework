import type { DatabaseSync } from 'node:sqlite';
import { requireCode, type Task } from '../../domain/Session.js';
import type { ActivityDetail } from '../../domain/Activity.js';

type Turn = Task['history'][number];

const pageSize = 40;

function offset(value: unknown, total: number) {
  requireCode(typeof value === 'string' && /^(0|[1-9]\d{0,15})$/.test(value), 'Invalid turn number');
  const index = Number(value);
  requireCode(Number.isSafeInteger(index) && index <= total, 'Turn outside this session');
  return index;
}

/**
 * Only the newest turn can change. Keep a short tail in jobs so notifications,
 * list queries and progress writes cost the same even on a very long session.
 * Archived indices are permanent, including after new turns or Git restores.
 */
export class TurnArchive {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS code_turns (
        job TEXT NOT NULL, ordinal INTEGER NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(job, ordinal)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS code_turn_activity ON code_turns(job, json_extract(body, '$.activity.id'));
      CREATE TABLE IF NOT EXISTS code_turn_details (
        job TEXT NOT NULL, entry TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(job, entry)
      ) WITHOUT ROWID;
      CREATE TRIGGER IF NOT EXISTS code_turn_cleanup AFTER DELETE ON jobs
      BEGIN
        DELETE FROM code_turns WHERE job=OLD.id;
        DELETE FROM code_turn_details WHERE job=OLD.id;
        DELETE FROM activity_details WHERE job=OLD.id;
      END;
    `);
    this.migrate();
  }

  // Move one old session at a time without changing its version, archive state
  // or update timestamp. A restart resumes at the next unmigrated session.
  private migrate() {
    const rows = this.db
      .prepare("SELECT id FROM jobs WHERE json_array_length(data, '$.history') > ?")
      .all(pageSize);
    if (!rows.length) return;
    const read = this.db.prepare('SELECT data FROM jobs WHERE id=?');
    const update = this.db.prepare('UPDATE jobs SET data=? WHERE id=?');
    for (const { id } of rows) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const task: Task = JSON.parse(String(read.get(id)!.data));
        update.run(JSON.stringify(this.stage(task)), id);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  // Called inside the job write transaction. Keep the caller's in-memory
  // history intact until the job, receipts and archived rows all commit.
  stage(task: Task): Task {
    const count = (task.history?.length ?? 0) - pageSize;
    if (count <= 0) return task;

    const insert = this.db.prepare('INSERT INTO code_turns(job,ordinal,body) VALUES(?,?,?)');
    const move = this.db.prepare(
      'INSERT INTO code_turn_details SELECT job,entry,body FROM activity_details WHERE job=? AND entry=?',
    );
    const remove = this.db.prepare('DELETE FROM activity_details WHERE job=? AND entry=?');
    const start = task.historyStart ?? 0;
    for (let i = 0; i < count; i++) {
      const turn = task.history[i];
      insert.run(task.id, start + i, JSON.stringify({ ...turn, model: turn.model ?? task.model }));
      for (const entry of turn.activity?.entries ?? []) {
        if (!entry.hasDetail || !entry.id) continue;
        move.run(task.id, entry.id);
        remove.run(task.id, entry.id);
      }
    }

    return { ...task, historyStart: start + count, history: task.history.slice(count) };
  }

  agent(task: Task, activity: string, id: string) {
    let turn = task.history.find(item => item.activity?.id === activity);
    if (!turn && task.historyStart) {
      const row = this.db
        .prepare("SELECT body FROM code_turns WHERE job=? AND json_extract(body, '$.activity.id')=?")
        .get(task.id, activity);
      if (row) turn = JSON.parse(String(row.body)) as Turn;
    }
    return turn?.activity?.agents?.find(agent => agent.id === id);
  }

  detail(task: Task, entry: string): ActivityDetail | undefined {
    if (!task.historyStart) return;
    const result = this.db
      .prepare('SELECT body FROM code_turn_details WHERE job=? AND entry=?')
      .get(task.id, entry);
    if (result) return JSON.parse(String(result.body));
  }

  at(task: Task, index: number): Turn | undefined {
    const start = task.historyStart ?? 0;
    if (index >= start) return task.history[index - start];
    const result = this.db
      .prepare('SELECT body FROM code_turns WHERE job=? AND ordinal=?')
      .get(task.id, index);
    if (result) return JSON.parse(String(result.body));
  }

  page(task: Task, query: { start?: unknown; before?: unknown }) {
    const tail = task.historyStart ?? 0;
    const historyTotal = tail + task.history.length;
    requireCode(query.start === undefined || query.before === undefined, 'Use one history cursor');
    const before = query.before === undefined ? historyTotal : offset(query.before, historyTotal);
    const historyStart =
      query.start === undefined ? Math.max(0, before - pageSize) : offset(query.start, historyTotal);
    const end = Math.min(before, historyStart + pageSize);
    const history: Turn[] = [];
    if (historyStart < tail) {
      const rows = this.db
        .prepare('SELECT body FROM code_turns WHERE job=? AND ordinal>=? AND ordinal<? ORDER BY ordinal')
        .all(task.id, historyStart, Math.min(tail, end));
      for (const row of rows) history.push(JSON.parse(String(row.body)));
    }
    if (end > tail) history.push(...task.history.slice(Math.max(0, historyStart - tail), end - tail));
    requireCode(history.length === end - historyStart, 'Conversation page unavailable', 503);
    return { historyStart, historyTotal, history };
  }
}
