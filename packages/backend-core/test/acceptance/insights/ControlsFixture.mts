// Synthetic source rows are inserted only after the disposable-owner guard.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import knex from 'knex';
import { api, fixture } from './DisposableInsightsOwner.mts';

export const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename },
  useNullAsDefault: true,
});
export async function seed(
  userId: string,
  identity = false,
  quote = 'I will check the fern collection tomorrow at 5 PM.',
) {
  const verification = '';
  const text = quote;

  const { id: conversationId } = await api('/conversations', {
    title: 'Isolated automation fixture',
    model: process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini',
    fresh: false,
  });
  assert.ok(await db('conversations').where({ id: conversationId, userId, fresh: false }).first('id'));
  const messageId = randomUUID(),
    memoryId = randomUUID(),
    now = Date.now();
  await db.transaction(async (tx) => {
    await tx('messages').insert({
      id: messageId,
      conversationId,
      role: 'user',
      timestamp: new Date(now),
      content: JSON.stringify([{ type: 'text', text }]),
    });
    await tx('memory_sources').insert({
      messageId,
      conversationId,
      userId,
      contentHash: createHash('sha256').update(text).digest('hex'),
      observedAt: now,
    });
    await tx('learned_memories').insert({
      id: memoryId,
      messageId,
      kind: 'prospective',
      state: 'open',
      quote,
      verification,
      recordedAt: now,
    });
  });

  if (identity) {
    const owner = await db('adaptive_identities').where({ userId, identityKey: 'builtin' }).first();
    await db('adaptive_sources').insert({ messageId, identityId: owner.id, consentRevision: owner.revision });
  }
  return { conversationId, memoryId };
}
