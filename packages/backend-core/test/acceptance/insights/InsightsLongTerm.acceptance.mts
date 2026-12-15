// Synthetic 11-month history in an isolated database with a live worker and API.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import knex from 'knex';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename },
  useNullAsDefault: true,
});
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const day = 86400000;
const now = Date.now();
const old = now - 335 * day;
const tomorrow = new Date(now + day).toISOString().slice(0, 10);
const quote = 'I will renew the observatory license on ' + tomorrow + ' at 5 PM.';
const savedQuote = 'I will renew the aquarium license on ' + tomorrow + ' at 3 PM.';
const savedId = randomUUID();
const messageId = randomUUID();
const learnedId = randomUUID();
const count = 512;
const cards = async () =>
  (await api(root)).items.filter((c: { summary: string }) => c.summary.includes('renew the'));
try {
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const { id: conversationId } = await api('/conversations', {
    model: 'openai/gpt-5.4-mini',
    title: 'Long range test',
    fresh: false,
  });
  await db.transaction(async (tx) => {
    const owner = await tx('insight_accounts').where({ userId }).first();
    const grants = JSON.parse(owner.grantedAt);
    await tx('insight_accounts')
      .where({ userId })
      .update({
        due: now,
        since: old - 1000,
        grantedAt: JSON.stringify({ ...grants, learned: old - 1000, memory: old - 1000 }),
        zoneHistory: JSON.stringify([{ since: old - 1000, zone: 'UTC' }]),
      });
    await tx('memory_learning')
      .where({ userId })
      .update({ enabledSince: old - 1000 });
    await tx('messages').insert({
      id: messageId,
      conversationId,
      role: 'user',
      timestamp: new Date(old),
      content: JSON.stringify([{ type: 'text', text: quote }]),
    });
    await tx('memory_sources').insert({
      messageId,
      conversationId,
      userId,
      contentHash: hash(quote),
      observedAt: old,
    });
    await tx('learned_memories').insert({
      id: learnedId,
      messageId,
      kind: 'prospective',
      state: 'open',
      quote,
      verification: '',
      recordedAt: old,
    });
    await tx('memories').insert({
      userId,
      id: savedId,
      content: savedQuote,
      contentHash: hash(savedQuote),
      scopeKey: 'personal',
      createdAt: new Date(old),
      updatedAt: new Date(old),
    });
    for (let j = 0; j < count; j += 64) {
      const rows = Array.from({ length: 64 }, (_, i) => ({
        content: 'Archive row ' + (j + i),
        at: old + day + j + i,
      }));
      await tx('memories').insert(
        rows.map(({ content, at }) => ({
          userId,
          id: randomUUID(),
          scopeKey: 'personal',
          content,
          contentHash: hash(content),
          createdAt: new Date(at),
          updatedAt: new Date(at),
        })),
      );
      await tx('learned_memories').insert(
        rows.map(({ content, at }) => ({
          id: randomUUID(),
          messageId,
          quote: content,
          kind: 'semantic',
          state: 'uncertain',
          verification: '',
          recordedAt: at,
        })),
      );
    }
    await tx('learned_memories').where({ messageId, kind: 'semantic' }).update({ state: 'reported' });
  });
  const items = await waitFor(async () => {
    const current = await cards();
    return current.length === 2 ? current : undefined;
  }, 'two old commitments');
  assert.ok(items.every((item: { confirmedDueAt: string }) => item.confirmedDueAt.startsWith(tomorrow)));
  await db('learned_memories').where({ id: learnedId }).update({ state: 'cancelled' });
  assert.equal((await cards()).length, 1);
  await db('memories').where({ id: savedId }).delete();
  assert.equal((await cards()).length, 0);
  console.log(
    'PASS both commitments after 335 days and 512 newer rows per source, cancellation and deletion',
  );
} finally {
  await db.destroy();
}
