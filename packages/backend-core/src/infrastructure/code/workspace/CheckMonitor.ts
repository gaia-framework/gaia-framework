import type { DatabaseSync } from 'node:sqlite';
import type { Task } from '../../../modules/code/domain/Session.js';

type Watch = { task: string; owner: string; sha: string; authority: string; expires: number; status: string };
type Reader = (watch: Watch) => Promise<string>;
type Reporter = (watch: Watch) => Promise<void>;

/** Only immutable task and commit references are stored. Reacquire access on every poll. */
export class CheckMonitor {
  private running = false;

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS code_check_watch(
      task TEXT PRIMARY KEY, owner TEXT NOT NULL, sha TEXT NOT NULL, authority TEXT NOT NULL,
      due INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL)`);
  }

  watch(task: Task, authority: string, state: string, now = Date.now()) {
    const terminal = state === 'passed' || state === 'failed';
    const status = terminal ? state : 'watching';
    this.db.prepare('INSERT OR REPLACE INTO code_check_watch VALUES(?,?,?,?,?,?,?)')
      .run(task.id, task.owner, task.pushed!, authority, now + 30000, now + 86400000, status);
    return { sha: task.pushed, status, state };
  }

  status(task: Task) {
    if (!task.pushed) return;
    return this.db.prepare('SELECT status,sha FROM code_check_watch WHERE task=? AND owner=? AND sha=?')
      .get(task.id, task.owner, task.pushed);
  }

  async tick(read: Reader, report: Reporter, now = Date.now()) {
    if (this.running || !this.db.isOpen) return;
    this.running = true;
    try {
      const rows = this.db.prepare("SELECT * FROM code_check_watch WHERE status='watching' AND due<=? ORDER BY due LIMIT 16")
        .all(now) as unknown as Watch[];
      for (const row of rows) {
        const state = row.expires <= now ? 'expired' : await read(row).catch(() => 'unavailable');
        if (!this.db.isOpen) return;
        const status = ['failed', 'passed', 'expired', 'revoked'].includes(state) ? state : 'watching';
        const changed = this.db.prepare("UPDATE code_check_watch SET status=?,due=? WHERE task=? AND sha=? AND status='watching' AND expires=? AND owner=? AND authority=?")
          .run(status, now + (state === 'unavailable' ? 120000 : 60000), row.task, row.sha, row.expires, row.owner, row.authority);
        if (changed.changes && status !== 'watching' && status !== 'revoked')
          await report({ ...row, status }).catch(() => undefined);
      }
    } finally { this.running = false; }
  }
}
