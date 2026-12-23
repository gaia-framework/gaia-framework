import type { Knex } from 'knex';
import { messageHistoryExceptionV1 } from '../../PlainTextHistory.js';

export async function up(db: Knex): Promise<void> {
  const predicate = messageHistoryExceptionV1(db.client.config.client === 'pg');
  await db.raw(`CREATE INDEX "messages_history_exceptions" ON "messages" ("conversationId") WHERE ${predicate}`);
}

export async function down(db: Knex): Promise<void> {
  await db.raw('DROP INDEX IF EXISTS "messages_history_exceptions"');
}
