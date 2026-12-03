import type { Knex } from 'knex';
import { up as addDefaultAssistant } from './db/knex/migrations/conversations/20261116000300_add_project_default_assistant.js';
import { up as addPins } from './db/knex/migrations/conversations/20261116000200_add_project_pinning.js';
import { up as createProjects } from './db/knex/migrations/conversations/20261115000100_add_projects.js';
import { up as createScope } from './db/knex/migrations/conversations/20261116000100_add_project_context_scope.js';
import { up as createMemories } from './db/knex/migrations/memories/20250623010539_create_memories_table.js';
import { up as createEmbeddings } from './db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js';
import { up as createDocuments } from './db/knex/migrations/embeddings/20261115010000_create_knowledge_documents.js';

/** Extend deliberately small persistence fixtures with the real project migrations. */
export async function addProjectContextSchema(db: Knex): Promise<void> {
  if (!(await db.schema.hasTable('users'))) await db.schema.createTable('users', t => t.string('id').primary());
  if (!(await db.schema.hasTable('instructions'))) await db.schema.createTable('instructions', t => {
    t.uuid('id').primary();
    t.string('userId');
    t.text('content');
    t.timestamp('createdAt');
    t.timestamp('updatedAt');
  });
  if (!(await db.schema.hasTable('conversations'))) await db.schema.createTable('conversations', t => {
    t.string('id').primary();
    t.string('userId');
    t.timestamp('lastActivityAt');
    t.string('purpose').defaultTo('chat');
  });
  if (!(await db.schema.hasTable('runs'))) await db.schema.createTable('runs', t => {
    t.string('id').primary();
    t.string('conversationId');
    t.string('status');
  });
  if (!(await db.schema.hasTable('projects'))) await createProjects(db);
  if (!(await db.schema.hasTable('memories'))) await createMemories(db);
  if (!(await db.schema.hasTable('embeddings'))) await createEmbeddings(db);
  if (!(await db.schema.hasTable('knowledge_documents'))) await createDocuments(db);
  await createScope(db);
  if (!(await db.schema.hasTable('assistants'))) await db.schema.createTable('assistants', t => {
    t.string('id').primary();
    t.string('createdBy');
  });
  if (!(await db.schema.hasColumn('projects', 'defaultAssistantId'))) await addDefaultAssistant(db);
  if (!(await db.schema.hasColumn('projects', 'pinned'))) await addPins(db);

  if (!(await db.schema.hasTable('realtime_sessions'))) await db.schema.createTable('realtime_sessions', t => {
    t.string('id').primary();
    t.string('conversationId');
    t.string('status');
  });
  if (!(await db.schema.hasTable('voice_sessions'))) await db.schema.createTable('voice_sessions', t => {
    t.string('sessionId').primary();
    t.string('conversationId');
    t.string('status');
    t.bigInteger('leaseExpiresAt').notNullable().defaultTo(0);
  });
  if (!(await db.schema.hasTable('subagents'))) await db.schema.createTable('subagents', t => {
    t.string('id').primary();
    t.string('parentConversationId');
    t.string('lifecycle');
  });
}
