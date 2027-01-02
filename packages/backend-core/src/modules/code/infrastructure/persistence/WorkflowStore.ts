import type { DatabaseSync } from 'node:sqlite';
import type { Workflow } from '../../domain/Workflow.js';
import { requireCode } from '../../domain/Session.js';

export class WorkflowStore {
  private cursor = 0;

  constructor(
    private readonly db: DatabaseSync,
    private readonly trusted?: (id: string) => { owner: string; authority: string },
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS code_workflows(
      owner TEXT PRIMARY KEY, active INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS workflow_active ON code_workflows(active);
      CREATE TABLE IF NOT EXISTS code_workflow_requests(
        owner TEXT, request TEXT, fingerprint TEXT, workflow TEXT, PRIMARY KEY(owner,request));`);
  }

  read(owner: string): Workflow | undefined {
    const row = this.db.prepare('SELECT data FROM code_workflows WHERE owner=?').get(owner);
    return row && JSON.parse(String(row.data));
  }

  pending(): Workflow[] {
    const rows = this.db
      .prepare('SELECT rowid,data FROM code_workflows WHERE active=1 AND rowid>? ORDER BY rowid LIMIT 32')
      .all(this.cursor);
    this.cursor = rows.length === 32 ? Number(rows.at(-1)!.rowid) : 0;
    return rows.map((row) => JSON.parse(String(row.data)));
  }

  prior(owner: string, request: string, fingerprint: string) {
    const row = this.db
      .prepare('SELECT * FROM code_workflow_requests WHERE owner=? AND request=?')
      .get(owner, request);
    if (!row) return;
    const workflow = this.read(owner);
    requireCode(
      row.fingerprint === fingerprint && workflow?.id === row.workflow,
      'Workflow request is stale',
      409,
    );
    return workflow;
  }

  create(plan: Workflow, request: string, fingerprint: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      requireCode(this.read(plan.owner)?.state !== 'running', 'A workflow is already running', 409);
      this.db
        .prepare('INSERT INTO code_workflow_requests VALUES(?,?,?,?)')
        .run(plan.owner, request, fingerprint, plan.id);
      this.save(plan);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  save(plan: Workflow) {
    this.db
      .prepare(
        'INSERT INTO code_workflows VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET active=excluded.active,data=excluded.data',
      )
      .run(plan.owner, plan.state === 'running' ? 1 : 0, JSON.stringify(plan));
  }

  receipt(owner: string, operation: string) {
    const row = this.db.prepare('SELECT job FROM receipts WHERE owner=? AND op=?').get(owner, operation);
    return row && String(row.job);
  }

  grant(owner: string, hash: string) {
    const row = this.db
      .prepare("SELECT session,authority FROM keys WHERE owner=? AND hash=? AND kind='access' AND expiry>?")
      .get(owner, hash, Date.now());
    if (!row && this.trusted) {
      const device = this.trusted(hash);
      requireCode(device.owner === owner, 'Workflow authorization expired', 401);
      return { session: 'device:' + hash, authority: device.authority };
    }
    requireCode(row?.session && row.authority, 'Workflow authorization expired', 401);
    return { session: String(row.session), authority: String(row.authority) };
  }
}
