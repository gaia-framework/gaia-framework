import type { Knex } from 'knex';
import { replaceSqliteOwnerConstraint } from '../media/20260907000100_add_image_edit_operations.js';

const previousOwners = [
  'message',
  'run_snapshot',
  'run_event',
  'run_approval',
  'tool_invocation',
  'connected_device_event',
  'workspace_run',
  'image_edit'
];

async function setMediaOwners(knex: Knex, owners: string[]): Promise<void> {
  if (!await knex.schema.hasTable('media_references'))
    return;

  if (knex.client.config.client === 'pg') {
    await knex.raw('ALTER TABLE media_references DROP CONSTRAINT IF EXISTS "media_references_ownerType_check"');
    await knex.raw(`ALTER TABLE media_references ADD CONSTRAINT "media_references_ownerType_check" CHECK ("ownerType" IN (${owners.map(owner => `'${owner}'`).join(',')}))`);
  } else
    await replaceSqliteOwnerConstraint(knex, owners);
}

export async function up(knex: Knex): Promise<void> {
  await setMediaOwners(knex, [...previousOwners, 'voice_recording']);

  if (await knex.schema.hasTable('messages')) {
    await knex.schema.alterTable('messages', table => {
      table.jsonb('voiceMetadata').nullable();
    });
  }

  await knex.schema.createTable('voice_sessions', table => {
    table.string('sessionId').primary().references('id').inTable('realtime_sessions').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('conversationId').notNullable();
    table.string('ownerId').notNullable();
    table.string('status').notNullable();
    table.integer('epoch').notNullable();
    table.integer('generation').notNullable();
    table.bigInteger('leaseExpiresAt').notNullable();
    table.jsonb('state').notNullable();
    table.index(['userId', 'conversationId']);
    table.index(['status', 'leaseExpiresAt']);
  });
  await knex.schema.createTable('voice_epochs', table => {
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('epoch').notNullable();
    table.string('providerSessionId').notNullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.primary(['sessionId', 'epoch']);
  });
  await knex.schema.createTable('voice_transcript_fragments', table => {
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('epoch').notNullable();
    table.string('eventId').notNullable();
    table.string('entryId').notNullable();
    table.bigInteger('sequence').notNullable();
    table.jsonb('fragment').notNullable();
    table.primary(['sessionId', 'epoch', 'eventId']);
    table.index(['sessionId', 'sequence']);
  });
  await knex.schema.createTable('voice_entry_projections', table => {
    table.string('id').primary().references('id').inTable('realtime_entries').onDelete('CASCADE');
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('revision').notNullable();
    table.jsonb('entry').notNullable();
  });
  await knex.schema.createTable('voice_recording_segments', table => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('epoch').notNullable();
    table.integer('segmentIndex').notNullable();
    table.string('kind').notNullable();
    table.string('status').notNullable();
    table.jsonb('segment').notNullable();
    table.unique(['sessionId', 'epoch', 'kind', 'segmentIndex']);
  });
  await knex.schema.createTable('voice_delegations', table => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('epoch').notNullable();
    table.string('providerDelegationId').notNullable();
    table.string('runId').notNullable();
    table.string('status').notNullable();
    table.jsonb('delegation').notNullable();
    table.integer('revision').notNullable().defaultTo(0);
    table.unique(['sessionId', 'epoch', 'providerDelegationId']);
    table.index(['runId']);
    table.index(['status']);
  });
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('messages', 'voiceMetadata')) {
    await knex.schema.alterTable('messages', table => {
      table.dropColumn('voiceMetadata');
    });
  }
  if (await knex.schema.hasTable('media_references')) {
    await knex('media_references').where({ ownerType: 'voice_recording' }).del();
  }

  await setMediaOwners(knex, previousOwners);

  for (const table of [
    'voice_delegations',
    'voice_recording_segments',
    'voice_entry_projections',
    'voice_transcript_fragments',
    'voice_epochs',
    'voice_sessions'
  ])
    await knex.schema.dropTableIfExists(table);
}
