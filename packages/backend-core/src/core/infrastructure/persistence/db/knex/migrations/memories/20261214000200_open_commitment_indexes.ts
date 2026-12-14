import type { Knex } from 'knex';
import { savedPledgePredicate } from '../../../../dao/knex/CommitmentIndex.js';

export async function up(db: Knex) {
  await db.raw(`CREATE INDEX IF NOT EXISTS memory_pledge_candidates
    ON memories ("userId", "projectId", "updatedAt" DESC, "createdAt" DESC, id)
    WHERE ${savedPledgePredicate(db.client.dialect === 'postgresql')}`);
  await db.raw(`CREATE INDEX IF NOT EXISTS learned_open_commitments
    ON learned_memories ("recordedAt" DESC, id, "messageId")
    WHERE kind = 'prospective' AND state = 'open' AND "supersededAt" IS NULL`);
}

export async function down(db: Knex) {
  await db.raw('DROP INDEX IF EXISTS learned_open_commitments');
  await db.raw('DROP INDEX IF EXISTS memory_pledge_candidates');
}
