import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const triggers = await sqliteTriggers(knex);
  await knex.schema.createTable('conversation_context_leases', table => {
    table.string('id').primary();
    table.string('conversationId').notNullable().references('id').inTable('conversations').onDelete('CASCADE');
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.bigInteger('expiresAt').notNullable();
    table.index(['conversationId', 'expiresAt']);
  });
  await knex.schema.alterTable('projects', table => {
    table.string('memoryMode', 20).notNullable().defaultTo('default');
  });
  for (const name of ['memories', 'embeddings', 'knowledge_documents']) {
    await knex.schema.alterTable(name, table => {
      table.string('projectId').nullable().references('id').inTable('projects').onDelete(name === 'knowledge_documents' ? 'SET NULL' : 'NO ACTION');
      table.index(['userId', 'projectId']);
    });
  }
  await knex.schema.alterTable('memories', table => {
    table.string('scopeKey', 64).notNullable().defaultTo('personal');
    table.string('sourceConversationId').nullable();
    table.dropUnique(['userId', 'contentHash'], 'memories_user_content_hash_unique');
    table.unique(['userId', 'scopeKey', 'contentHash'], { indexName: 'memories_scope_content_hash_unique' });
  });
  await restoreSqliteTriggers(knex, triggers);
  await backfillLegacySubagents(knex);
}

interface LegacyContextRecord {
  contextScope?: unknown;
  [key: string]: unknown;
}

function withLegacyScope(value: string | LegacyContextRecord, projectId: string | null): string {
  const record: LegacyContextRecord = typeof value === 'string' ? JSON.parse(value) : value;

  return JSON.stringify(record.contextScope === undefined
    ? { ...record, contextScope: { version: 1, projectId, mode: 'default' } }
    : record);
}

async function backfillLegacySubagents(knex: Knex): Promise<void> {
  // Only migration-time records with owned chat provenance receive a default.
  // Runtime missing-scope validation remains fail closed after this upgrade.
  if (!await knex.schema.hasColumn('subagents', 'configuration')) return;

  let after = '';

  while (true) {
    const workers = await knex('subagents as s')
      .join('runs as parent', 'parent.id', 's.parentRunId')
      .join('conversations as c', 'c.id', 'parent.conversationId')
      .leftJoin('projects as p', 'p.id', 'c.projectId')
      .whereRaw('?? = ??', ['parent.userId', 's.userId'])
      .whereRaw('?? = ??', ['c.userId', 's.userId'])
      .where(query => query.whereNull('s.parentConversationId').orWhereRaw('?? = ??', ['s.parentConversationId', 'c.id']))
      .where(query => query.whereNull('c.purpose').orWhere('c.purpose', 'chat'))
      .where(query => query.whereNull('c.projectId').orWhere(nested => nested
        .whereRaw('?? = ??', ['p.userId', 's.userId']).where('p.memoryMode', 'default')))
      .where('s.id', '>', after).orderBy('s.id').limit(100)
      .select('s.id', 's.userId', 's.configuration', 's.conversationId', 's.parentRunId', 'c.projectId', 'c.id as parentConversationId');

    if (!workers.length) return;

    for (const worker of workers) {
      const parent = await knex('run_execution_snapshots').where({ runId: worker.parentRunId }).first('payload');
      const captured = parent && (typeof parent.payload === 'string' ? JSON.parse(parent.payload) : parent.payload).contextScope;
      if (captured && (captured.version !== 1 || captured.mode !== 'default' || captured.projectId !== (worker.projectId ?? null))) continue;

      await knex('subagents').where({ id: worker.id, userId: worker.userId })
        .update({ configuration: withLegacyScope(worker.configuration, worker.projectId ?? null) });
      await backfillLegacyAdmissions(knex, worker);
    }

    after = workers.at(-1)!.id;
  }
}

async function backfillLegacyAdmissions(knex: Knex, worker: {
  id: string; userId: string; conversationId: string; parentConversationId: string; projectId: string | null;
}): Promise<void> {
  const admissions = await knex('subagent_admissions as a')
    .join('runs as child', 'child.id', 'a.runId')
    .join('runs as parent', 'parent.id', 'a.parentRunId')
    .where({ 'a.subagentId': worker.id, 'a.userId': worker.userId,
      'child.userId': worker.userId, 'child.subagentId': worker.id, 'child.conversationId': worker.conversationId,
      'parent.userId': worker.userId, 'parent.conversationId': worker.parentConversationId })
    .select('a.runId', 'a.parentRunId', 'a.configuration');

  for (const admission of admissions) {
    if (admission.configuration) {
      await knex('subagent_admissions').where({ runId: admission.runId, userId: worker.userId })
        .update({ configuration: withLegacyScope(admission.configuration, worker.projectId ?? null) });
    }

    for (const runId of [admission.parentRunId, admission.runId]) {
      const snapshot = await knex('run_execution_snapshots').where({ runId }).first('payload');
      if (!snapshot) continue;

      await knex('run_execution_snapshots').where({ runId })
        .update({ payload: withLegacyScope(snapshot.payload, worker.projectId ?? null) });
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  const triggers = await sqliteTriggers(knex);
  // Never silently expose project data or collapse duplicate memories on rollback.
  const scoped = await Promise.all(['memories', 'embeddings', 'knowledge_documents'].map(
    table => knex(table).whereNotNull('projectId').first('id'),
  ));
  const isolated = await knex('projects').where('memoryMode', 'project-only').first('id');
  if (scoped.some(Boolean) || isolated) throw new Error('Remove scoped memory and project-only projects before rolling back context scope.');

  await knex.schema.alterTable('memories', table => {
    table.dropUnique(['userId', 'scopeKey', 'contentHash'], 'memories_scope_content_hash_unique');
    table.unique(['userId', 'contentHash'], { indexName: 'memories_user_content_hash_unique' });
    table.dropColumn('scopeKey');
    table.dropColumn('sourceConversationId');
  });
  for (const name of ['memories', 'embeddings', 'knowledge_documents']) {
    await knex.schema.alterTable(name, table => {
      table.dropIndex(['userId', 'projectId']);
      table.dropColumn('projectId');
    });
  }
  await knex.schema.alterTable('projects', table => table.dropColumn('memoryMode'));
  await knex.schema.dropTable('conversation_context_leases');
  await restoreSqliteTriggers(knex, triggers);
}

// SQLite table rebuilds performed by Knex do not preserve attached FTS synchronization triggers.
async function sqliteTriggers(knex: Knex): Promise<Array<{ name: string; sql: string }>> {
  if (knex.client.config.client === 'pg') return [];

  return knex('sqlite_master').where({ type: 'trigger' })
    .whereIn('tbl_name', ['memories', 'embeddings', 'knowledge_documents'])
    .whereNotNull('sql').select('name', 'sql');
}

async function restoreSqliteTriggers(knex: Knex, triggers: Array<{ name: string; sql: string }>): Promise<void> {
  for (const trigger of triggers) {
    await knex.raw('DROP TRIGGER IF EXISTS ??', [trigger.name]);
    await knex.raw(trigger.sql);
  }
}
