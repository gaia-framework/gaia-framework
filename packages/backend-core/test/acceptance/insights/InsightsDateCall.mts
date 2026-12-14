import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import type { Insight, Preferences } from '../../../src/modules/proactive-intelligence/domain/Insight.js';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mjs';

// Run against a dedicated Insights.local.mts --voice fixture with --disposable-owner.
// Distinct promises allow both transports to be verified on the same owner.
// Turning off date clarification removes an alert, not the learned memory.
export const managed = {
  text: 'I will send the observatory report at five PM.',
  pledge: /^i(?: will|['’]ll) send the observatory report at (?:five|5(?::00)?)\s*p\.?\s*m[.!]?$/i,
};
export const realtime = {
  text: 'I will review the budget proposal at five PM.',
  pledge: /^i(?: will|['’]ll) review the budget proposal at (?:five|5(?::00)?)\s*p\.?\s*m[.!]?$/i,
};
const question = /^(?:(?:mm-hmm|okay)[.,!]?\s+){0,2}which day do you mean[?.!]?$/i;
const tomorrow = /^tomorrow[.!]?$/i;

async function synthesize(text: string) {
  const file = join(fixture.directory, randomUUID() + '.wav');
  try {
    await generateFixture(file, false, text);
    return wavePcm(await readFile(file));
  } finally {
    await rm(file, { force: true });
  }
}

export function verifyExchange(
  turn: 1 | 2,
  bytes: number,
  caller: string,
  reply: string,
  { pledge } = managed,
) {
  assert.ok(bytes > 12000, 'Expected a spoken response to each turn');
  assert.ok((turn === 1 ? pledge : tomorrow).test(caller.trim()), 'Unexpected caller transcript');
  if (turn === 1) {
    assert.ok(question.test(reply), 'Expected only the missing-day question');
  } else {
    assert.ok(reply && !reply.includes('?') && !question.test(reply), 'Expected an acknowledgement');
    assert.ok(
      !/\b(?:scheduled|set (?:a |the )?reminder|remind you)\b/i.test(reply),
      'Unexpected reminder claim',
    );
  }
  console.log('PASS spoken exchange', { turn, bytes });
}

async function verifyCommitment(conversationId: string, messages: string[], pledge: RegExp) {
  await api('/memories/organize', { projectId: null });
  const item = await waitFor(async () => {
    const { items } = (await api(root)) as { items: Insight[] };
    return items.find(
      (i) => i.kind === 'commitment' && i.evidence.some((e) => e.conversationId === conversationId),
    );
  }, 'the clarified voice commitment');
  assert.equal(item.evidence.length, 2);
  for (const [index, e] of item.evidence.entries()) {
    assert.equal(e.source, 'learned');
    assert.ok(e.conversationId === conversationId && e.messageId === messages[index], 'Wrong voice evidence');
    assert.ok((index === 0 ? pledge : tomorrow).test(e.excerpt.trim()), 'Wrong evidence quotation');
  }
  const due = new Date(item.evidence[1].observedAt);
  due.setUTCDate(due.getUTCDate() + 1);
  due.setUTCHours(17, 0, 0, 0);
  assert.equal(item.expiresAt, due.toISOString());
  assert.ok(item.summary.includes(due.toISOString().slice(0, 10)));
  console.log('PASS commitment with separate caller evidence and the confirmed day at 17:00 UTC');
  return item.id;
}

export async function verifyDateCall(
  verifyCall: (conversationId: string, first: Uint8Array, second: Uint8Array) => Promise<string[]>,
  scenario = managed,
) {
  const path = root + '/preferences';
  const before = (await api(path)) as Preferences;
  assert.ok(before.enabled && !before.paused && !before.voice);
  assert.ok(before.sources.includes('learned') && before.categories.includes('commitment'));
  assert.equal(before.timeZone, 'UTC');
  assert.equal(before.clarifyDates, false);
  const [first, second] = await Promise.all([synthesize(scenario.text), synthesize('Tomorrow.')]);
  const settings = (await api(
    path,
    { revision: before.revision, clarifyDates: true },
    'PATCH',
  )) as Preferences;
  let itemId: string;
  try {
    assert.ok(settings.clarifyDates && !settings.voice);
    const chat = (await api('/conversations', {
      model: 'openai/gpt-5.4-mini',
      title: 'Synthetic missing day',
      fresh: false,
      assistantId: null,
    })) as { id: string };
    const messages = await verifyCall(chat.id, first, second);
    itemId = await verifyCommitment(chat.id, messages, scenario.pledge);
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: fixture.filename, options: { readonly: true } },
      useNullAsDefault: true,
    });
    try {
      const orphan = await db('learned_memories').where({ messageId: messages[1] }).first('id');
      assert.equal(orphan, undefined, 'A date answer must not become a separate memory');
    } finally {
      await db.destroy();
    }
  } finally {
    await api(path, { revision: settings.revision, clarifyDates: false }, 'PATCH');
  }
  await waitFor(async () => {
    const { items } = (await api(root)) as { items: Insight[] };
    return items.some((item) => item.id === itemId) ? undefined : true;
  }, 'withdrawal when date clarification is disabled');
  console.log('PASS disabling clarification withdrew the commitment');
}
