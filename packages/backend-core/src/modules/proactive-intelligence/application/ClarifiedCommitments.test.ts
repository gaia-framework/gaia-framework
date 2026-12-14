import assert from 'node:assert/strict';
import { defaults, personal, type InsightSettings } from '../domain/Insight.js';
import { answeredDay, chatQuestion, isDayQuestion, voiceQuestion } from '../domain/DateClarification.js';
import { memoryRules, undatedClock, type Statement } from '../domain/MemoryRules.js';
import { ClarificationPolicy } from './ClarificationPolicy.js';
import { clarifyCommitments } from './ClarifiedCommitments.js';
import type { Account } from './Ports.js';

describe('Owner-confirmed commitment dates', () => {
  const start = Date.parse('2026-12-14T23:59:00Z');
  const owner: Account = {
    userId: 'u',
    revision: 1,
    since: 0,
    due: 0,
    zoneHistory: [{ since: 0, zone: 'UTC' }],
    grantedAt: { clarifyDates: start },
    settings: { ...defaults(), enabled: true, clarifyDates: true, sources: ['learned'] },
  };
  const config: InsightSettings = {
    enabled: true,
    shadow: false,
    memoryEnabled: true,
    model: '',
    actionsEnabled: false,
    dailyModelLimit: 0,
    dailyNotificationLimit: 0,
    reconcileIntervalMs: 60000,
  };
  const original = 'I will send the report at 5 PM.';
  const chat = {
    userId: 'u',
    projectId: null,
    conversationId: 'c',
    mode: 'chat' as const,
    text: original,
    requestedAt: start,
  };
  const voice = { ...chat, mode: 'voice' as const };
  const reply = {
    statement: original,
    statementId: 's',
    conversationId: 'c',
    question: 'Which day do you mean?',
    answer: 'Tomorrow.',
    answerId: 'a',
    observedAt: start + 120000,
  };
  async function candidates(
    changes: Partial<typeof reply> & { nextCaption?: string } = {},
    a = owner,
    fields: Partial<Statement> = {},
  ) {
    const record: Statement = {
      id: 'm',
      messageId: 's',
      conversationId: 'c',
      basis: 'prospective',
      observed: start,
      originalZone: 'UTC',
      quote: original,
      ...fields,
    };
    const answer = { ...reply, ...changes };
    const now = Math.max(start, answer.observedAt);
    await clarifyCommitments(a, personal, [record], now, async (ids) => {
      assert.deepEqual(ids, ['s']);
      return [answer];
    });
    return memoryRules([record], personal, now, 'UTC');
  }
  it('uses the reply clock across midnight and cites both owner turns verbatim', async () => {
    const [item] = await candidates();
    assert.equal(item.expiresAt, '2026-12-16T17:00:00.000Z');
    assert.deepEqual(
      item.evidence.map((e) => [e.messageId, e.excerpt]),
      [
        ['s', original],
        ['a', 'Tomorrow.'],
      ],
    );
    assert.equal((await candidates({ answer: 'Today.' }))[0].expiresAt, '2026-12-15T17:00:00.000Z');
  });
  it('only uses a new grant’s own confirmed turns when two calls repeat a promise', async () => {
    const prior: Statement = {
      id: 'prior',
      messageId: 's',
      conversationId: 'c',
      basis: 'prospective',
      observed: start,
      originalZone: 'UTC',
      quote: original,
    };
    const current = {
      ...prior,
      id: 'new',
      messageId: 'new-s',
      conversationId: 'new-c',
      observed: start + 300000,
    };
    const grant = { ...owner, grantedAt: { clarifyDates: start + 200000 } };
    const answer = {
      ...reply,
      statementId: current.messageId,
      conversationId: current.conversationId,
      answerId: 'new-a',
      observedAt: start + 310000,
    };
    const now = answer.observedAt;
    const resolve = async (records: Statement[]) => {
      await clarifyCommitments(grant, personal, records, now, async (ids) => {
        assert.deepEqual(ids, ['new-s']);
        return [reply, answer];
      });
      return memoryRules(records, personal, now, 'UTC');
    };
    // When extraction omitted the new promise, the earlier one does not regain consent.
    assert.deepEqual(await resolve([prior]), []);
    const result = await resolve([prior, current]);
    assert.equal(result.length, 1);
    assert.deepEqual(
      result[0].evidence.map((e) => e.messageId),
      ['new-s', 'new-a'],
    );
  });

  it('loads more than 300 clock-only commitments without losing the first or last answer', async () => {
    const records: Statement[] = Array.from({ length: 301 }, (_, i) => ({
      id: 'm' + i,
      messageId: 's' + i,
      conversationId: 'c' + i,
      basis: 'prospective',
      observed: start,
      originalZone: 'UTC',
      quote: original,
    }));
    const sizes: number[] = [];
    await clarifyCommitments(owner, personal, records, reply.observedAt, async (ids) => {
      sizes.push(ids.length);
      return ids.map((id) => ({
        ...reply,
        statementId: id,
        conversationId: 'c' + id.slice(1),
        answerId: 'a' + id.slice(1),
      }));
    });
    assert.deepEqual(sizes, [300, 1]);
    assert.ok(records.every((row, index) => row.dayAnswer?.messageId === 'a' + index));
  });

  it('requires the same owner statement, conversation, question and immediate answer', async () => {
    for (const changes of [
      { statementId: 'b' },
      { conversationId: 'd' },
      { statement: 'I will send the report at 4 PM.' },
      { question: 'Should I guess tomorrow?' },
      { question: 'Which day do you mean? I booked it.' },
      { answer: 'Tomorrow if ready.' },
      { answer: 'Maybe today.' },
      { answer: 'Tomorrow at 4 PM.' },
      { observedAt: start - 1 },
      { observedAt: start + 600001 },
    ]) {
      assert.deepEqual(await candidates(changes), [], JSON.stringify(changes));
    }
  });
  it('rejects absent and revoked grants, and changes of time zone between messages', async () => {
    for (const a of [
      { ...owner, grantedAt: {} },
      { ...owner, grantedAt: { clarifyDates: start + 1 } },
      { ...owner, settings: { ...owner.settings, paused: true } },
      { ...owner, settings: { ...owner.settings, clarifyDates: false } },
      { ...owner, zoneHistory: [{ zone: 'America/Chicago', since: start + 20000 }] },
    ])
      assert.deepEqual(await candidates({}, a), []);
  });
  it('rejects ambiguous local times when clocks repeat or skip', async () => {
    const eastern = {
      ...owner,
      grantedAt: { clarifyDates: 0 },
      zoneHistory: [{ zone: 'America/New_York', since: 0 }],
    };
    for (const [date, clock] of [
      ['2026-11-01', '1:30 am'],
      ['2026-03-08', '2:30 am'],
    ]) {
      const t = Date.parse(date + 'T05:00:00Z');
      const quote = 'I will send the report at ' + clock;
      assert.deepEqual(
        await candidates({ statement: quote, observedAt: t + 1000, answer: 'today' }, eastern, {
          quote,
          observed: t,
          originalZone: 'America/New_York',
        }),
        [],
      );
    }
  });
  it('accepts only a matching same-call echo if voice captions arrive out of order', async () => {
    for (const nextCaption of [
      'Got it.',
      'Okay, tomorrow then.',
      'Okay, tomorrow.',
      'Got it, tomorrow at 5 p.m.',
    ]) {
      assert.equal((await candidates({ nextCaption }))[0].expiresAt, '2026-12-16T17:00:00.000Z');
    }
    for (const nextCaption of ['Okay, today.', 'Got it, tomorrow at 8 p.m.', 'What will you do?']) {
      assert.deepEqual(await candidates({ nextCaption }), []);
    }
    assert.equal((await candidates({ question: 'Mm-hmm.', nextCaption: reply.question })).length, 1);
  });
  it('does not turn unanswered spoken clocks into undated work as they age', () => {
    const record: Statement = {
      id: 's',
      basis: 'prospective',
      observed: start,
      quote: 'I will call you at five PM.',
    };
    assert.deepEqual(memoryRules([record], personal, start + 3 * 86400000, 'UTC'), []);
  });
  it('rejects a grant that changed mid-request or began after admission', async () => {
    let reads = 0;
    const unstable = new ClarificationPolicy(
      config,
      async () => ({ ...owner, revision: ++reads }),
      async () => personal,
    );
    assert.equal(await unstable.instruction(voice), undefined);
    const stable = new ClarificationPolicy(
      config,
      async () => owner,
      async () => personal,
    );
    assert.equal(await stable.instruction({ ...chat, requestedAt: start - 1 }), undefined);
  });
  it('holds a later confirmed deadline until the selected review window', async () => {
    const s: Statement = {
      id: 'm',
      quote: original,
      messageId: 's',
      conversationId: 'c',
      basis: 'prospective',
      observed: start,
      originalZone: 'UTC',
    };
    const confirmed = { ...reply, answer: '2026-12-17' };
    await clarifyCommitments(owner, personal, [s], reply.observedAt, async () => [confirmed]);
    assert.deepEqual(memoryRules([s], personal, reply.observedAt, 'UTC'), []);
    const [item] = memoryRules([s], personal, Date.parse('2026-12-16T00:00:00Z'), 'UTC');
    assert.equal(item.expiresAt, '2026-12-17T17:00:00.000Z');
  });
  it('accepts single complete dates, never the partial tokens in a malformed answer', () => {
    for (const text of ['2026-12-25', 'December 25th, 2026', '25 December 2026']) {
      assert.equal(answeredDay(text, start, 'UTC'), '2026-12-25');
    }
    for (const text of [
      'today 12 2030',
      'tomorrow 25, 2069',
      '4 today 2028',
      '2026-02-29',
      'next week',
      '12/10/2026',
    ]) {
      assert.equal(answeredDay(text, start, 'UTC'), undefined);
    }
  });
  it('handles clock and speech formats without accepting other plans or recurrences', () => {
    for (const clock of ['five p.m.', '5p.m.', '5 PM', '17:00 UTC']) {
      assert.ok(undatedClock('I will bring the report at ' + clock), clock);
    }
    assert.equal(isDayQuestion('Mm-hmm. Okay. Which day do you mean?'), true);
    assert.equal(isDayQuestion('Cancel that. Which day do you mean?'), false);
    for (const text of [
      'I will skip lunch at 2 pm',
      'I will meet you on Tuesdays at 4 pm',
      'I will have no meeting at 4 pm',
      'I will meet you once they approve at 4 pm',
      'I will send the report at 17:99',
      'I will call at noon at 4 pm',
      'I will tell Sam his meeting is at 4 pm',
      'I will send the report tomorrow at 5 pm',
      'Maybe I will send it at 5 pm',
      'I will call near midnight at 5 pm',
    ]) {
      assert.equal(undatedClock(text), undefined, text);
    }
  });
  it('provides narrow guidance independent of ranking, speech alerts and automatic actions', async () => {
    const policy = new ClarificationPolicy(
      config,
      async () => owner,
      async () => personal,
    );
    assert.equal(await policy.instruction(chat), chatQuestion);
    assert.equal(await policy.instruction(voice), voiceQuestion);
    assert.equal(await policy.instruction({ ...chat, text: 'Tomorrow.' }), undefined);
    assert.equal(defaults().clarifyDates, false);
  });
  it('fails closed for ineligible scopes, disabled deployment and missing topic or source', async () => {
    const scoped = { assistantId: 'a', projectId: 'p' };
    for (const scope of [
      undefined,
      scoped,
      { ...personal, assistantId: 'a' },
      { ...personal, projectId: 'p' },
    ]) {
      const policy = new ClarificationPolicy(
        config,
        async () => owner,
        async () => scope,
      );
      assert.equal(await policy.instruction(voice), undefined);
    }
    for (const patch of [
      { shadow: true },
      { enabled: false },
      { visibleCategories: [] },
      { memoryEnabled: false },
    ]) {
      const policy = new ClarificationPolicy(
        { ...config, ...patch },
        async () => owner,
        async () => personal,
      );
      assert.equal(await policy.instruction(chat), undefined);
    }
    for (const patch of [{ clarifyDates: false }, { paused: true }, { categories: [] }, { sources: [] }]) {
      const policy = new ClarificationPolicy(
        config,
        async () => ({ ...owner, settings: { ...owner.settings, ...patch } }),
        async () => personal,
      );
      assert.equal(await policy.instruction(voice), undefined);
    }
    const authorized = {
      ...owner,
      settings: { ...owner.settings, sources: ['learned', 'assistant:a', 'project:p'] },
    };
    const policy = new ClarificationPolicy(
      config,
      async () => authorized,
      async () => scoped,
    );
    assert.equal(await policy.instruction({ ...chat, projectId: 'p' }), chatQuestion);
  });
});
