import assert from 'node:assert/strict';
import type { Insight } from '@gaia-framework/core-sdk';
import { api, root, waitFor } from './DisposableInsightsOwner.mts';
import type { Knex } from 'knex';

export async function changeInNewChat(
  db: Knex,
  userId: string,
  previousId: string,
  text: string,
  state: 'open' | 'cancelled',
) {
  const model = process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini';
  const { id: conversationId } = await api('/conversations', {
    title: 'Change a prior commitment',
    model,
    fresh: false,
  });
  const { runId } = await api('/runs', {
    model,
    conversationId,
    content: [{ type: 'text', text }],
    tools: [],
  });
  await waitFor(async () => {
    const run = await api('/runs/' + runId);
    assert.ok(!['failed', 'cancelled'].includes(run.status), 'Expected a normal conversation');
    return run.status === 'completed' ? true : undefined;
  }, 'commitment update');
  const next = await waitFor(
    async () =>
      db('learned_memories as l')
        .join('memory_sources as s', 'l.messageId', 's.messageId')
        .where({ 's.userId': userId, 's.conversationId': conversationId, 'l.previousId': previousId })
        .first('l.id', 'l.state'),
    'cross-chat memory update',
  );
  assert.equal(next.state, state);
  const title =
    state === 'cancelled'
      ? 'Check a reminder for a cancelled commitment'
      : 'Check a reminder after a schedule change';
  await waitFor(async () => {
    const { items } = await api(root);
    return items.find(
      (item: Insight) =>
        item.title === title && item.evidence.some((ref) => ref.conversationId === conversationId),
    );
  }, 'reminder review after ' + state);
  return next.id;
}
