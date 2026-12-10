import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('memory_assertions', (t) => {
    t.string('operationKey', 64).primary();
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.uuid('memoryId').nullable().references('id').inTable('memories').onDelete('SET NULL');
    t.uuid('messageId').nullable();
    t.string('contentHash', 64).notNullable();
    t.string('scopeKey', 64).notNullable();
    t.boolean('revoked').notNullable().defaultTo(false);
    t.index(['memoryId']);
    t.index(['userId', 'messageId']);
  });
  await db.schema.createTable('memory_assertion_versions', (t) => {
    t.uuid('memoryId').primary().references('id').inTable('memories').onDelete('CASCADE');
    t.integer('version').notNullable();
  });
  await db.schema.createTable('memory_learning', (t) => {
    t.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
    t.boolean('enabled').notNullable();
    t.bigInteger('enabledSince').notNullable();
  });
  await db.schema.createTable('memory_scope_cutoffs', (t) => {
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('scopeKey').notNullable();
    t.bigInteger('cutoff').notNullable();
    t.primary(['userId', 'scopeKey']);
  });
  await db.schema.createTable('memory_sources', (t) => {
    t.uuid('messageId').primary().references('id').inTable('messages').onDelete('CASCADE');
    t.string('conversationId').notNullable().references('id').inTable('conversations').onDelete('CASCADE');
    t.string('userId').notNullable().references('userId').inTable('memory_learning').onDelete('CASCADE');
    t.string('projectId').nullable().references('id').inTable('projects').onDelete('CASCADE');
    t.string('contentHash', 64).notNullable();
    t.bigInteger('observedAt').notNullable();
    t.bigInteger('availableAt').nullable();
    t.string('token').nullable();
    t.boolean('priority').notNullable().defaultTo(false);
    t.integer('attempts').notNullable().defaultTo(0);
    t.boolean('allowSupport').notNullable().defaultTo(true);
    t.index(['availableAt', 'messageId']);
  });
  await db.schema.createTable('memory_consolidation_usage', (t) => {
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.bigInteger('day').notNullable();
    t.integer('requests').notNullable();
    t.primary(['userId', 'day']);
  });
  await db.schema.createTable('memory_shadow_decisions', (t) => {
    t.uuid('messageId').primary().references('messageId').inTable('memory_sources').onDelete('CASCADE');
    t.text('proposals').notNullable();
    t.bigInteger('createdAt').notNullable();
  });
  await db.schema.createTable('learned_memories', (t) => {
    t.uuid('id').primary();
    t.uuid('messageId').notNullable().references('messageId').inTable('memory_sources').onDelete('CASCADE');
    t.string('kind', 20).notNullable();
    t.string('commitmentKey', 64).nullable().index();
    t.string('state', 16).notNullable();
    t.text('quote').notNullable();
    t.text('verification').notNullable();
    t.string('basis', 24).notNullable().defaultTo('owner_statement');
    t.boolean('pinned').notNullable().defaultTo(false);
    t.bigInteger('recordedAt').notNullable();
    t.uuid('conflictSavedId').nullable().references('id').inTable('memories').onDelete('CASCADE');
    t.uuid('previousId').nullable().references('id').inTable('learned_memories').onDelete('SET NULL');
    t.bigInteger('supersededAt').nullable();
    t.index(['previousId']);
    t.index(['messageId', 'kind']);
  });
  await db.schema.createTable('memory_supersessions', (t) => {
    t.uuid('memoryId').primary().references('id').inTable('memories').onDelete('CASCADE');
    t.text('remaining').nullable();
    t.string('remainingHash', 64).nullable();
    t.uuid('replacementId').nullable().references('id').inTable('learned_memories').onDelete('SET NULL');
    t.bigInteger('supersededAt').notNullable();
  });
  const columns = Object.keys(await db('memories').columnInfo());
  const projection = columns
    .map((k) =>
      k === 'content'
        ? 'COALESCE(x.remaining,m.content) AS content'
        : k === 'contentHash'
          ? 'COALESCE(x."remainingHash",m."contentHash") AS "contentHash"'
          : 'm."' + k.replaceAll('"', '""') + '"',
    )
    .join(', ');
  await db.raw(
    'CREATE VIEW eligible_memories AS SELECT ' +
      projection +
      ' FROM memories m LEFT JOIN memory_supersessions x ON x."memoryId"=m.id WHERE x."memoryId" IS NULL OR x.remaining IS NOT NULL',
  );
  await db.schema.createTable('memory_corroborations', (t) => {
    t.uuid('memoryId').notNullable().references('id').inTable('learned_memories').onDelete('CASCADE');
    t.uuid('sourceId').notNullable().references('messageId').inTable('memory_sources').onDelete('CASCADE');
    t.text('quote').notNullable();
    t.primary(['memoryId', 'sourceId']);
    t.index(['sourceId']);
  });
  await db.schema.createTable('memory_support', (t) => {
    t.uuid('memoryId').notNullable().references('id').inTable('learned_memories').onDelete('CASCADE');
    t.uuid('sourceId').notNullable().references('messageId').inTable('memory_sources').onDelete('CASCADE');
    t.text('quote').notNullable();
    t.string('role', 16).notNullable();
    t.index(['sourceId', 'memoryId']);
  });
  await db.schema.createTable('memory_actions', (t) => {
    t.uuid('memoryId').notNullable().references('id').inTable('learned_memories').onDelete('CASCADE');
    t.string('kind', 20).notNullable();
    t.uuid('resourceId').notNullable().unique();
    t.string('fingerprint', 64).notNullable();
    t.string('status', 16).notNullable();
    t.primary(['memoryId', 'kind']);
  });
  await db.schema.createTable('memory_revisions', (t) => {
    t.increments('sequence');
    t.uuid('memoryId').notNullable().references('id').inTable('memories').onDelete('CASCADE');
    t.text('content').notNullable();
    t.timestamp('recordedAt').notNullable().defaultTo(db.fn.now());
    t.bigInteger('endedAt').nullable();
    t.index(['memoryId', 'sequence']);
  });
  await db.raw(
    'INSERT INTO memory_revisions ("memoryId", content, "recordedAt") SELECT id, content, COALESCE("updatedAt", CURRENT_TIMESTAMP) FROM memories',
  );
  // Enforce revocation even for maintenance writes outside the memory service.
  const triggers = [
    // A correction can happen while a provider is embedding the previous version.
    // Invalidate all generations and leases atomically. Reconciliation indexes the eligible remainder.
    [
      'memory_vector_suppress',
      'memory_supersessions',
      'INSERT',
      'DELETE FROM memory_embeddings WHERE "memoryId" = NEW."memoryId"',
    ],
    [
      'memory_vector_change',
      'memory_supersessions',
      'UPDATE OF remaining, "remainingHash"',
      'DELETE FROM memory_embeddings WHERE "memoryId" = NEW."memoryId"',
    ],
    [
      'memory_vector_restore',
      'memory_supersessions',
      'DELETE',
      'DELETE FROM memory_embeddings WHERE "memoryId" = OLD."memoryId"',
    ],
    [
      'memory_support_remove',
      'memory_sources',
      'DELETE',
      'DELETE FROM learned_memories WHERE id IN (SELECT "memoryId" FROM memory_support WHERE "sourceId" = OLD."messageId")',
    ],
    [
      'memory_assertion_edit',
      'memories',
      'UPDATE OF content, "projectId"',
      'DELETE FROM learned_memories WHERE "conflictSavedId" = OLD.id; UPDATE memory_assertions SET revoked = TRUE WHERE "memoryId" = OLD.id; DELETE FROM memory_sources WHERE "messageId" IN (SELECT "messageId" FROM memory_assertions WHERE "memoryId" = OLD.id)',
    ],
    [
      'memory_assertion_delete',
      'memories',
      'DELETE',
      'DELETE FROM learned_memories WHERE id IN (SELECT "replacementId" FROM memory_supersessions WHERE "memoryId" = OLD.id); UPDATE memory_assertions SET revoked = TRUE WHERE "memoryId" = OLD.id; DELETE FROM memory_sources WHERE "messageId" IN (SELECT "messageId" FROM memory_assertions WHERE "memoryId" = OLD.id)',
    ],
    [
      'memory_source_edit',
      'messages',
      'UPDATE OF content, role, "conversationId"',
      'DELETE FROM memory_sources WHERE "messageId" = OLD.id',
    ],
    [
      'memory_source_move',
      'conversations',
      'UPDATE OF "projectId", "userId", purpose',
      'DELETE FROM memory_sources WHERE "conversationId" = OLD.id',
    ],
    [
      'memory_revision_create',
      'memories',
      'INSERT',
      'INSERT INTO memory_revisions ("memoryId", content) VALUES (NEW.id, NEW.content)',
    ],
    [
      'memory_revision_edit',
      'memories',
      'UPDATE OF content',
      'INSERT INTO memory_revisions ("memoryId", content) VALUES (NEW.id, NEW.content)',
    ],
  ];
  for (const [name, table, event, sql] of triggers) {
    const timing = event === 'DELETE' ? 'BEFORE' : 'AFTER';
    const fields =
      name === 'memory_assertion_edit'
        ? ['content', 'projectId']
        : name === 'memory_source_move'
          ? ['projectId', 'userId', 'purpose']
          : name === 'memory_source_edit'
            ? ['content', 'role', 'conversationId']
            : name === 'memory_revision_edit'
              ? ['content']
              : [];
    const changed = db.client.config.client === 'pg' ? 'IS DISTINCT FROM' : 'IS NOT';
    const when = fields.length
      ? ' WHEN (' + fields.map((f) => `OLD."${f}" ${changed} NEW."${f}"`).join(' OR ') + ')'
      : '';
    if (db.client.config.client === 'pg') {
      await db.raw(
        `CREATE FUNCTION ${name}_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${sql}; RETURN ${event === 'DELETE' ? 'OLD' : 'NEW'}; END $$`,
      );
      await db.raw(
        `CREATE TRIGGER ${name} ${timing} ${event} ON ${table} FOR EACH ROW${when} EXECUTE FUNCTION ${name}_fn()`,
      );
    } else {
      await db.raw(
        `CREATE TRIGGER ${name} ${timing} ${event} ON ${table} FOR EACH ROW${when} BEGIN ${sql}; END`,
      );
    }
  }
}

export async function down(db: Knex): Promise<void> {
  // Old readers cannot recognize supersession markers. Remove retracted saved facts before removing that filter.
  for (const part of await db('memory_supersessions').whereNotNull('remaining')) {
    // Downgrade exposes the still-current portion only. Collapse an existing same-scope duplicate if necessary.
    const row = await db('memories').where({ id: part.memoryId }).first();
    const same = await db('memories')
      .where({ userId: row.userId, scopeKey: row.scopeKey, contentHash: part.remainingHash })
      .whereNot({ id: row.id })
      .first();
    if (same) await db('memories').where({ id: row.id }).delete();
    else
      await db('memories')
        .where({ id: row.id })
        .update({ content: part.remaining, contentHash: part.remainingHash });
  }
  await db('memories')
    .whereIn('id', db('memory_supersessions').whereNull('remaining').select('memoryId'))
    .delete();
  for (const [name, table] of [
    ['memory_vector_suppress', 'memory_supersessions'],
    ['memory_vector_change', 'memory_supersessions'],
    ['memory_vector_restore', 'memory_supersessions'],
    ['memory_support_remove', 'memory_sources'],
    ['memory_assertion_edit', 'memories'],
    ['memory_assertion_delete', 'memories'],
    ['memory_source_edit', 'messages'],
    ['memory_source_move', 'conversations'],
    ['memory_revision_create', 'memories'],
    ['memory_revision_edit', 'memories'],
  ]) {
    if (db.client.config.client === 'pg') {
      await db.raw(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
      await db.raw(`DROP FUNCTION IF EXISTS ${name}_fn()`);
    } else await db.raw(`DROP TRIGGER IF EXISTS ${name}`);
  }
  await db.raw('DROP VIEW IF EXISTS eligible_memories');
  await db.schema.dropTableIfExists('memory_assertion_versions');
  for (const table of [
    'memory_revisions',
    'memory_actions',
    'memory_support',
    'memory_corroborations',
    'memory_supersessions',
    'learned_memories',
    'memory_shadow_decisions',
    'memory_consolidation_usage',
    'memory_sources',
    'memory_scope_cutoffs',
    'memory_learning',
    'memory_assertions',
  ])
    await db.schema.dropTableIfExists(table);
}
