import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type {
  RunWorkReader,
  WorkChat,
  WorkRequest,
  WorkRun,
} from '../../../../application/services/runs/RunWorkReader.js';
import CoreTypes from '../../../di/types.js';
import { authorizedMemoryConversation } from '../memory/AuthorizedMemoryConversation.js';

type Stored = Omit<WorkRun, 'sameCall'> & {
  scopeVersion: string | number;
  scopeProject: string | null;
  scopeMode: string;
  fresh: unknown;
  chatFresh: unknown;
  chatAssistant: string | null;
  originalChat: string;
  originalOwner: string;
  session: string | null;
};

function eligible(row: Stored, owner: string, req: WorkRequest) {
  return (
    row.originalOwner === owner &&
    row.originalChat === row.conversationId &&
    row.fresh == null &&
    (row.chatFresh == null || row.chatFresh === false || row.chatFresh === 0 || row.chatFresh === 'false') &&
    Number(row.scopeVersion) === 1 &&
    ['default', 'project-only'].includes(row.scopeMode) &&
    row.scopeProject === (req.projectId ?? null) &&
    row.chatAssistant === (req.assistantId ?? null)
  );
}

@injectable()
export class KnexRunWorkReader implements RunWorkReader {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  private chats(owner: string) {
    const q = this.db('conversations as c').where('c.userId', owner);
    authorizedMemoryConversation(q);
    return q;
  }

  async privateChats(owner: string, ids: string[]): Promise<WorkChat[]> {
    return this.chats(owner).whereIn('c.id', ids).select('c.id', 'c.projectId', 'c.assistantId');
  }

  // Paths are fixed literals. Only these admission fields are projected into application memory.
  private field(path: string, alias: string) {
    return this.db.client.config.client === 'pg'
      ? this.db.raw('jsonb_extract_path_text(s.payload, ?, ?) as ??', [...path.split('.'), alias])
      : this.db.raw('json_extract(s.payload, ?) as ??', ['$.' + path, alias]);
  }

  private async session(owner: string, req: WorkRequest) {
    if (!req.runId) return;
    const row = await this.db('runs as r')
      .join('run_execution_snapshots as s', 's.runId', 'r.id')
      .where({ 'r.id': req.runId, 'r.userId': owner, 'r.conversationId': req.conversationId })
      .first(this.field('voice.sessionId', 'session'));
    return row?.session as string | undefined;
  }

  private query(owner: string, req: WorkRequest) {
    const q = this.chats(owner)
      .join('runs as r', 'r.conversationId', 'c.id')
      .join('run_execution_snapshots as s', 's.runId', 'r.id')
      .where({
        'r.userId': owner,
        'c.projectId': req.projectId ?? null,
        'r.projectId': req.projectId ?? null,
        'c.assistantId': req.assistantId ?? null,
      })
      .whereNull('r.parentRunId')
      .where((f) => f.whereNull('r.origin').orWhere('r.origin', 'interactive'));
    if (req.runId) q.whereNot('r.id', req.runId);
    // A short answer or a previous status query is not itself another completed task.
    const work = this.db('tool_invocations as i')
      .whereRaw('?? = ??', ['i.runId', 'r.id'])
      .whereNotIn('i.functionName', [
        'find_work',
        'list_activity',
        'get_briefing',
        'get_delegation',
        'explain_outcome',
      ]);
    q.where((f) => {
      f.whereIn('r.status', ['queued', 'running']);
      if (req.completedSince)
        f.orWhere((terminal) =>
          terminal
            .whereIn('r.status', ['completed', 'failed', 'cancelled'])
            .where('r.updatedAt', '>=', req.completedSince!)
            .whereExists(work),
        );
    });
    return q.select(
      'r.id',
      'r.status',
      'r.statusDetail',
      'r.updatedAt',
      'r.conversationId',
      'c.title',
      this.field('contextScope.version', 'scopeVersion'),
      this.field('contextScope.mode', 'scopeMode'),
      this.field('contextScope.projectId', 'scopeProject'),
      this.field('contextScope.fresh', 'fresh'),
      this.field('conversationSnapshot.fresh', 'chatFresh'),
      this.field('conversationSnapshot.assistantId', 'chatAssistant'),
      this.field('conversationSnapshot.id', 'originalChat'),
      this.field('conversationSnapshot.userId', 'originalOwner'),
      this.field('voice.sessionId', 'session'),
    );
  }

  async *interactive(owner: string, req: WorkRequest) {
    const session = await this.session(owner, req);
    const q = this.query(owner, req).orderBy('r.id').limit(100);
    let after: string | undefined;
    for (;;) {
      const batch = q.clone();
      if (after) batch.where('r.id', '>', after);
      const rows: Stored[] = await batch;
      yield rows
        .filter((r) => eligible(r, owner, req))
        .map((r) => ({
          id: r.id,
          title: r.title,
          conversationId: r.conversationId,
          updatedAt: r.updatedAt,
          status: r.status,
          statusDetail: r.statusDetail,
          sameCall: !!session && r.session === session,
        }));
      if (rows.length < 100) return;
      after = rows.at(-1)!.id;
    }
  }
}
