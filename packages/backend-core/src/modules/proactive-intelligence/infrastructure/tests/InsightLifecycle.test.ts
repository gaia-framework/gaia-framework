import * as visits from '../persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import * as initiative from '../persistence/db/knex/migrations/insights/20261213000200_initiative.js';
import * as controls from '../persistence/db/knex/migrations/insights/20261214000100_insight_controls.js';
import * as continuity from '../persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import * as operations from '../persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';
import { recordingZone } from '../../domain/CommitmentDate.js';
import { strict as assert } from 'node:assert';
import knex, { type Knex } from 'knex';
import { InsightWorker } from '../../application/InsightWorker.js';
import { InsightService } from '../../application/InsightService.js';
import { memoryRules, type Statement } from '../../domain/MemoryRules.js';
import { quiet, targetDay, isBriefingSlot } from '../../domain/Timing.js';
import { day, iso, defaults, personal, type Candidate, type InsightSettings } from '../../domain/Insight.js';
import { parseCategories } from '../../domain/CategoryPolicy.js';
import type { Sources } from '../../application/Ports.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';
import { writeInsightChannels } from '../persistence/InsightChannels.js';
import { up, down } from '../persistence/db/knex/migrations/insights/20261213000100_create_insights.js';

const owner = 'test-owner';
const start = Date.parse('2026-03-08T12:00:00Z');
const commitment = (quote: string): Statement => ({ id: '1', quote, observed: start, basis: 'saved' });
describe('Insights evidence and local scheduling', () => {
  it('retains the day after tomorrow, waits for the briefing window and preserves the local clock across DST', () => {
    const observed = Date.parse('2026-03-07T16:05:00Z');
    const nextDay = Date.parse('2026-03-08T16:05:00Z');
    const record = {
      ...commitment('I will renew the aquarium pass the day after tomorrow at 5 PM.'),
      observed,
    };
    const check = (quote: string, at = nextDay) =>
      memoryRules([{ ...record, quote }], personal, at, 'America/New_York');
    assert.deepEqual(check(record.quote, observed), []);
    assert.equal(check(record.quote)[0]?.confirmedDueAt, '2026-03-09T21:00:00.000Z');
    assert.deepEqual(check(record.quote.replace('the day', 'two days')), []);
    assert.deepEqual(check(record.quote.replace('the day', 'one day')), []);
    assert.deepEqual(check(record.quote.replace('the day', 'the week')), []);
  });
  it('preserves the calendar day across a short night and repeated hour', () => {
    assert.equal(targetDay('Tomorrow', Date.parse('2026-03-08T04:30Z'), 'America/New_York'), '2026-03-08');
    const p = { ...defaults(), timeZone: 'America/New_York', briefingTime: '01:30' };
    for (const time of ['2026-11-01T05:35Z', '2026-11-01T06:35Z']) {
      assert.ok(isBriefingSlot(p, Date.parse(time)));
      assert.ok(quiet(p, Date.parse(time)));
    }
    assert.equal(quiet(p, Date.parse('2026-03-08T12:00Z')), false);
  });
  it('abstains on conditional, negated, ambiguous, second-hand or impossible dates', () => {
    for (const quote of [
      'Maybe tomorrow',
      'I will review it today or tomorrow',
      'I will leave if invited tomorrow',
      'I will not leave tomorrow',
      'I will send the email 2026-02-30',
      'She said tomorrow',
      'I will call next Monday',
    ]) {
      assert.deepEqual(memoryRules([commitment(quote)], personal, start, 'UTC'), [], quote);
    }
  });
  it('does not promote date precision beyond what was observed', () => {
    assert.equal(memoryRules([commitment('I will call today')], personal, start, 'UTC')[0].urgent, false);
    const record = commitment('I will call at 12:25 UTC today');
    assert.equal(memoryRules([record], personal, start, 'UTC')[0].urgent, true);
    assert.equal(memoryRules([record], personal, start + 26 * 60000, 'UTC').length, 0);
  });
  it('distinguishes conflicts and independent repetitions', () => {
    const sources: Statement[] = [
      commitment('My preferred host is Azure'),
      { ...commitment('My preferred host is local'), id: '2' },
    ];
    const episode = {
      ...commitment('I reviewed the readiness report'),
      basis: 'episode' as const,
      conversationId: 'a',
    };
    sources.push(episode, episode, episode);
    assert.deepEqual(
      memoryRules(sources, personal, start, 'UTC').map((c) => c.kind),
      ['conflict'],
    );
    sources.push(
      { ...episode, conversationId: 'b', observed: start + day },
      { ...episode, conversationId: 'c', observed: start + 2 * day },
    );
    assert.equal(
      memoryRules(sources, personal, start + 2 * day, 'UTC').filter((c) => c.kind === 'automation').length,
      1,
    );
  });
});

describe('Insights lifecycle with a real SQL lease', () => {
  let db: Knex,
    repo: KnexInsightRepository,
    now: number,
    api: InsightService,
    worker: InsightWorker,
    config: InsightSettings,
    sources: Sources;
  let candidates: Candidate[],
    reads: number,
    deliveries: string[],
    channels: { toast: boolean; push: boolean };
  const page = () => api.list(owner, {});
  const tick = async (ms = 60001) => {
    now += ms;
    await worker.sweep();
  };
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys=ON');
    await db.schema.createTable('users', (t) => t.string('id').primary());
    await db('users').insert({ id: owner });
    await up(db);
    await operations.up(db);
    await visits.up(db);
    await initiative.up(db);
    await controls.up(db);
    await continuity.up(db);
    repo = new KnexInsightRepository(db, undefined, undefined, async (_, _owner, patch) => {
      channels = { toast: patch.toast ?? channels.toast, push: patch.push ?? channels.push };
    });
    now = start;
    reads = 0;
    deliveries = [];
    channels = { toast: false, push: false };
    config = {
      enabled: true,
      shadow: false,
      actionsEnabled: true,
      model: '',
      dailyNotificationLimit: 3,
      interruptionCategories: ['commitment'],
      dailyModelLimit: 1,
      reconcileIntervalMs: 60000,
    };
    candidates = [
      {
        ...personal,
        key: 'current',
        title: 'A reminder',
        kind: 'commitment',
        summary: 'Review forecast',
        why: 'Due shortly',
        classification: 'supported',
        urgent: true,
        evidence: [
          { source: 'memory', label: 'Owner', excerpt: 'I will review forecasts', observedAt: iso(now) },
        ],
        expiresAt: iso(start + 7 * day),
        verifiedAt: iso(now),
        actions: ['draft'],
      },
    ];
    sources = {
      catalog: async () => ['memory', 'learned'].map((id) => ({ id, kind: id, label: id, description: id })),
      valid: async () => true,
      destinations: async () => [personal],
      collect: async () => {
        reads++;
        return candidates;
      },
      channels: async () => channels,
      notify: async (_, id) => {
        deliveries.push(id);
      },
      investigate: async () => '',
      rank: async () => [],
      voiceAllowed: async (_, id, session) => id === 'regular' && session === 'active',
    };
    api = new InsightService(repo, sources, config, () => now);
    worker = new InsightWorker(repo, sources, config, () => now);
  });
  afterEach(async () => {
    await continuity.down(db);
    await controls.down(db);
    await initiative.down(db);
    await visits.down(db);
    await operations.down(db);
    await down(db);
    await db.destroy();
  });
  const enable = () => api.save(owner, { revision: 0, enabled: true, sources: ['memory'], voice: true });

  it('surfaces the next verified milestone after a previous update expired without repeating unchanged evidence', async () => {
    sources.checkSteps = async () => new Map([['npm example@1.0.0', { done: true, detail: 'Published' }]]);
    candidates = [];
    await api.save(owner, { revision: 0, enabled: true, sources: ['memory'], investigate: true });
    const opts = await api.continuity.update(owner, {
      revision: 1,
      action: 'settings',
      smartCatchUp: true,
      backgroundInvestigations: true,
    });
    const goal = {
      title: 'Publish app',
      action: 'save_goal',
      state: 'active',
      steps: [
        { label: 'npm example@1.0.0', done: false },
        { label: 'Check build', done: false },
      ],
    } as const;
    const saved = await api.continuity.update(owner, {
      ...goal,
      steps: [...goal.steps],
      revision: opts.revision,
    });
    await tick();
    const first = (await page()).items[0];
    await api.feedback(owner, first.id, { action: 'read', revision: first.revision });
    await tick(day + 1);
    await tick();
    assert.deepEqual((await api.continuity.read(owner, {})).groups, []);
    await api.continuity.update(owner, {
      ...goal,
      steps: [goal.steps[0], { ...goal.steps[1], done: true }],
      id: saved.goals[0].id,
      revision: saved.revision,
    });
    await tick();
    const latest = await api.continuity.read(owner, {});
    assert.equal(latest.groups.length, 1);
    assert.match(latest.groups[0].summary, /All tracked steps/);
    assert.deepEqual(latest.groups[0].itemIds, [first.id]);
  });

  it('expires ranking signals even for a paused account and never revives them on resuming', async () => {
    await api.save(owner, { revision: 0, enabled: true, sources: ['memory'], personalize: true });
    const opts = await api.continuity.update(owner, {
      revision: 1,
      action: 'settings',
      rememberFeedback: true,
    });
    await tick();
    const item = (await page()).items[0];
    await api.feedback(owner, item.id, { action: 'fewer', revision: item.revision });
    assert.equal((await api.continuity.read(owner, {})).signals.length, 1);
    const paused = await api.save(owner, { revision: opts.revision, paused: true });
    await tick(8 * day);
    assert.equal((await db('insight_learning')).length, 0);
    await api.save(owner, { revision: paused.revision, paused: false });
    assert.deepEqual((await api.continuity.read(owner, {})).signals, []);
  });

  describe('smart catch-up delivery', () => {
    let held: boolean;
    let targets: (string | null)[];

    const routine = (key: string): Candidate => ({ ...candidates[0], key, summary: key, urgent: false });
    const sent = async () => (await repo.items(owner, personal)).filter((item) => item.notified !== null);
    const acknowledge = async () => {
      const review = await api.review.catchUp(owner, {});
      assert.ok(review.checkpoint);
      await api.review.acknowledge(owner, { checkpoint: review.checkpoint });
    };

    beforeEach(async () => {
      held = true;
      targets = [];
      sources.busy = async () => held;
      sources.notify = async (_, id, target, canPush) => {
        deliveries.push(id);
        if (await canPush()) targets.push(target);
      };
      await api.save(owner, {
        revision: 0,
        enabled: true,
        sources: ['memory'],
        level: 'proactive',
        push: true,
        voice: true,
        respectAvailability: true,
      });
      await api.continuity.update(owner, { revision: 1, action: 'settings', smartCatchUp: true });
    });

    it('releases held routine updates in batches of five with one interruption per batch', async () => {
      candidates = Array.from({ length: 7 }, (_, i) => routine('Report ' + i));
      await tick();
      const { groups } = await api.continuity.read(owner, {});
      assert.equal(groups.length, 1);
      assert.equal(groups[0].itemIds.length, 7);
      assert.deepEqual(deliveries, []);
      assert.equal((await api.operations.diagnostics(owner)).interruptions, 0);

      held = false;
      await tick();
      assert.deepEqual(targets, [null]);
      assert.equal((await sent()).length, 5);
      assert.equal((await api.operations.diagnostics(owner)).interruptions, 1);
      await tick();
      assert.equal(deliveries.length, 1);
      await tick(3600000);
      assert.deepEqual(targets, [null, null]);
      assert.equal((await sent()).length, 7);
      assert.ok((await page()).items.every((item) => !item.read));
      await tick(3600000);
      assert.equal(deliveries.length, 2);
      assert.equal((await api.operations.diagnostics(owner)).interruptions, 2);
    });

    it('keeps a held urgent item separate and leaves routine updates for the next interruption', async () => {
      candidates.push(routine('First report'), routine('Second report'));
      await tick();
      const { groups } = await api.continuity.read(owner, {});
      const urgent = groups.find((group) => group.urgent);
      assert.equal(urgent?.itemIds.length, 1);
      assert.equal(groups.find((group) => !group.urgent)?.itemIds.length, 2);
      assert.deepEqual(deliveries, []);
      held = false;
      await tick();
      assert.deepEqual(targets, urgent?.itemIds);
      assert.deepEqual(
        (await sent()).map((item) => item.id),
        urgent?.itemIds,
      );
      await tick(3600000);
      assert.deepEqual(targets, [urgent?.itemIds[0], null]);
      assert.equal((await sent()).length, 3);
    });

    it('skips seen and acknowledged alerts across push and voice, reopening a changed digest', async () => {
      await tick();
      const original = (await page()).items[0];
      await acknowledge();
      candidates.push({ ...candidates[0], key: 'seen', summary: 'Already seen' });
      await tick();
      const seen = (await page()).items.find((item) => item.id !== original.id)!;
      await api.feedback(owner, seen.id, { action: 'read', revision: seen.revision });
      held = false;
      await tick();
      assert.deepEqual((await api.continuity.read(owner, {})).groups, []);
      assert.equal((await api.get(owner, original.id)).read, false);
      assert.equal((await api.review.quiet(owner, {})).eligible, 0);
      assert.equal(
        (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
        null,
      );
      assert.deepEqual(deliveries, []);
      assert.equal((await api.operations.diagnostics(owner)).interruptions, 0);

      candidates[0].summary = 'A revised forecast is due sooner';
      await tick();
      assert.deepEqual(targets, [original.id]);
      assert.deepEqual(
        (await sent()).map((item) => item.id),
        [original.id],
      );
    });

    it('rechecks acknowledgements after the bell event and before provider delivery', async () => {
      held = false;
      const allowed: boolean[] = [];
      sources.notify = async (_, _id, _target, canPush) => {
        allowed.push(await canPush());
        await acknowledge();
        allowed.push(await canPush());
      };
      await tick();
      assert.deepEqual(allowed, [true, false]);
    });

    it('respects opting out during a hold and restores individual notifications', async () => {
      candidates = [routine('First report'), routine('Second report')];
      await tick();
      await api.continuity.update(owner, { revision: 2, action: 'settings', smartCatchUp: false });
      held = false;
      await tick();
      assert.equal(targets.length, 1);
      assert.ok(targets[0]);
      assert.deepEqual(
        (await sent()).map((item) => item.id),
        targets,
      );
    });
  });

  it('rolls preferences back with a failed channel write and rejects stale delivery grants', async () => {
    const atomic = new KnexInsightRepository(db, undefined, undefined, writeInsightChannels);
    const service = new InsightService(atomic, sources, config, () => now);
    const first = { revision: 0, enabled: true, sources: ['memory'], push: true };
    await assert.rejects(service.save(owner, first), /user_preferences/);
    assert.equal((await atomic.account(owner)).revision, 0);
    await db.schema.createTable('user_preferences', (t) => {
      t.string('userId').primary();
      t.text('preferences');
      t.string('customInstructionsId');
      t.timestamp('createdAt');
      t.timestamp('updatedAt');
    });
    sources.channels = async (userId) => {
      const row = await db('user_preferences').where({ userId }).first();
      return row ? JSON.parse(row.preferences).notifications.insights : { toast: false, push: false };
    };
    assert.equal((await service.save(owner, first)).push, true);
    await service.save(owner, { revision: 1, toast: true, push: false });
    await assert.rejects(service.save(owner, { revision: 1, push: true }));
    assert.deepEqual(await sources.channels(owner), { toast: true, push: false });
    await db.raw(
      "CREATE TRIGGER block_updates BEFORE UPDATE ON user_preferences BEGIN SELECT RAISE(ABORT, 'blocked write'); END",
    );
    await assert.rejects(service.save(owner, { revision: 2, push: true }), /blocked write/);
    assert.equal((await atomic.account(owner)).revision, 2);
    assert.deepEqual(await sources.channels(owner), { toast: true, push: false });
  });

  it('respects an operator personalization stop immediately but preserves journal undo', async () => {
    const events: string[] = [];
    const store = new KnexInsightRepository(db, undefined, async (_, event) => {
      events.push(event.record ? 'write' : 'undo');
    });
    const service = new InsightService(store, sources, config, () => now);
    sources.catalog = async () =>
      ['learned', 'identity'].map((id) => ({ id, kind: id, label: id, description: id }));
    candidates[0].evidence = [
      { ...candidates[0].evidence[0], source: 'learned', conversationId: 'chat', messageId: 'm' },
    ];
    await service.save(owner, {
      revision: 0,
      enabled: true,
      sources: ['learned', 'identity'],
      personalize: true,
      reflectOnFeedback: true,
    });
    await tick();
    const [entry] = (await service.list(owner, {})).items;
    const reviewed = await service.feedback(owner, entry.id, {
      revision: entry.revision,
      action: 'inaccurate',
    });
    assert.deepEqual(events, ['write']);
    config.personalizationEnabled = false;
    assert.equal((await service.settings(owner)).reflectOnFeedback, false);
    const restored = await service.feedback(owner, entry.id, { revision: reviewed.revision, action: 'undo' });
    await service.feedback(owner, entry.id, { revision: restored.revision, action: 'inaccurate' });
    assert.deepEqual(events, ['write', 'undo']);
  });
  it('marks only the reviewed page, once, without touching reads or other destinations', async () => {
    await enable();
    candidates = Array.from({ length: 31 }, (_, i) => ({
      ...candidates[0],
      key: 'update-' + i,
      title: 'Update ' + i,
    }));
    await tick();
    const first = await api.review.catchUp(owner, {});
    assert.equal(first.items.length, 30);
    assert.equal(first.remaining, 1);
    assert.equal(first.lastVisitAt, null);
    const checkpoint = first.checkpoint!;
    await assert.rejects(api.review.acknowledge('other', { checkpoint }));
    await assert.rejects(api.review.acknowledge(owner, { checkpoint, projectId: 'other' }));
    const attempts = await Promise.allSettled(
      [1, 2].map(() => api.review.acknowledge(owner, { checkpoint })),
    );
    assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((await db('insight_items').whereNotNull('reviewedDigest')).length, 30);
    assert.equal((await db('insight_items').where({ seen: true })).length, 0);
    const last = await api.review.catchUp(owner, {});
    assert.equal(last.items.length, 1);
    await api.review.acknowledge(owner, { checkpoint: last.checkpoint! });
    assert.equal((await api.review.catchUp(owner, {})).items.length, 0);
    assert.equal((await api.review.catchUp(owner, {})).lastVisitAt, iso(now));
    assert.equal((await api.review.catchUp(owner, { assistantId: 'other' })).lastVisitAt, null);
    candidates[0].summary = 'A verified change';
    await tick();
    assert.equal((await api.review.catchUp(owner, {})).items.length, 1);
  });

  it('rejects a stale review and erases linked revision data after withdrawal', async () => {
    await api.save(owner, { revision: 0, enabled: true, sources: ['memory', 'learned'] });
    await tick();
    const item = (await page()).items[0];
    const first = await api.review.catchUp(owner, {});
    await api.feedback(owner, item.id, { revision: item.revision, action: 'read' });
    await assert.rejects(api.review.acknowledge(owner, { checkpoint: first.checkpoint! }), /changed/);
    assert.deepEqual(
      (await api.get(owner, item.id)).revisions.map((r) => r.reason),
      ['read', 'created'],
    );
    assert.equal((await repo.review.revisions('other', item.id)).length, 0);
    const next = await api.review.catchUp(owner, {});
    await api.review.acknowledge(owner, { checkpoint: next.checkpoint! });
    config.shadow = true;
    assert.equal((await api.review.catchUp(owner, {})).lastVisitAt, null);
    config.shadow = false;
    await api.save(owner, { revision: 1, sources: ['learned'] });
    for (const table of ['insight_items', 'insight_dependencies', 'insight_revisions', 'insight_visits']) {
      assert.equal((await db(table)).length, 0, table);
    }
  });

  it('previews quiet hours and channels without reserving a delivery or writing settings', async () => {
    await api.save(owner, {
      revision: 0,
      enabled: true,
      sources: ['memory'],
      quietStart: '10:00',
      quietEnd: '15:00',
      timeZone: 'UTC',
    });
    await tick();
    const before = await api.settings(owner);
    const report = await api.review.quiet(owner, {
      preview: { toast: true, quietStart: '00:00', quietEnd: '00:00' },
    });
    assert.deepEqual(
      report.reasons.map((r) => r.code),
      ['channel', 'quiet'],
    );
    assert.equal(report.preview?.eligible, 1);
    assert.deepEqual(await api.settings(owner), before);
    assert.equal((await db('insight_reservations')).length, 0);
    assert.deepEqual(deliveries, []);
  });

  it('keeps a covered commitment in the inbox without an alert or voice offer', async () => {
    await enable();
    channels.push = true;
    candidates[0].covered = true;
    await tick();
    assert.equal((await page()).items.length, 1);
    assert.deepEqual(deliveries, []);
    assert.ok((await api.review.quiet(owner, {})).reasons.some((r) => r.code === 'covered'));
    assert.equal(
      (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
      null,
    );
    delete candidates[0].covered;
    await tick();
    assert.equal(deliveries.length, 1);
  });
  it('discards a hydrated page when access disappears before returning or acknowledging it', async () => {
    await enable();
    await tick();
    const first = await api.review.catchUp(owner, {});
    let checks = 0;
    sources.valid = async () => ++checks <= 2;
    await assert.rejects(api.review.catchUp(owner, {}), /changed/);
    checks = 0;
    await assert.rejects(api.review.acknowledge(owner, { checkpoint: first.checkpoint! }), /changed/);
    assert.equal((await db('insight_visits')).length, 0);
  });
  it('keeps a stranded alert reservation separate from the current daily allowance', async () => {
    await enable();
    await tick();
    const item = (await page()).items[0];
    await repo.reserve(owner, 1, 'alert:' + item.id, 'alert:2026-03-08', 3, now, 3600000);
    now += day + 1;
    const result = await api.review.quiet(owner, { preview: { toast: true } });
    assert.deepEqual(
      result.preview?.reasons.map((r) => r.code),
      ['sent'],
    );
    assert.equal(result.preview?.eligible, 0);
  });

  it('removes legacy items without a dependency index on a source revocation', async () => {
    await api.save(owner, { revision: 0, enabled: true, sources: ['memory', 'learned'] });
    await tick();
    await db('insight_dependencies').del();
    await api.save(owner, { revision: 1, sources: ['learned'] });
    assert.deepEqual(await db('insight_items'), []);
    assert.deepEqual(await db('insight_revisions'), []);
  });

  it('stays silent for a week of empty checks even with every interruption channel enabled', async () => {
    candidates = [];
    config.model = 'test-model';
    await api.save(owner, {
      revision: 0,
      enabled: true,
      model: true,
      personalize: true,
      voice: true,
      toast: true,
      push: true,
      sources: ['memory'],
      level: 'proactive',
      briefingTime: '12:00',
      timeZone: 'UTC',
    });
    let calls = 0;
    sources.rank = async () => {
      calls++;
      return [];
    };
    for (let hour = 0; hour < 168; hour++) {
      await tick(3600000);
      if (hour % 24 === 23) {
        assert.deepEqual(await api.voice(owner, { conversationId: 'regular', sessionId: 'active' }), {
          announcement: null,
        });
        assert.equal((await api.review.catchUp(owner, {})).checkpoint, null);
        assert.equal((await api.review.quiet(owner, {})).eligible, 0);
      }
    }
    assert.ok(reads >= 168);
    assert.equal(calls, 0);
    assert.deepEqual(deliveries, []);
    assert.deepEqual(await db('insight_reservations'), []);
    assert.deepEqual(await db('insight_items'), []);
  });

  it('preserves a zero owner budget across partial updates and delivers by rule without calling a model', async () => {
    config.model = 'test-model';
    assert.equal((await api.status(owner)).modelRequestCeiling, 1);
    await api.save(owner, {
      revision: 0,
      enabled: true,
      model: true,
      push: true,
      sources: ['memory'],
      dailyModelLimit: 0,
    });
    await api.save(owner, { revision: 1, personalize: true });
    assert.equal((await api.settings(owner)).dailyModelLimit, 0);
    candidates.push({ ...candidates[0], key: 'another', summary: 'A second urgent item' });
    let calls = 0;
    sources.rank = async () => {
      calls++;
      return [1, 0];
    };
    await tick();
    assert.equal(deliveries.length, 1);
    assert.equal(calls, 0);
    assert.equal((await api.operations.diagnostics(owner)).modelRequests, 0);
    config.enabled = false;
    await assert.rejects(api.save(owner, { revision: 2, dailyModelLimit: 1 }));
  });

  it('does not let personalization demote a time-sensitive item behind a routine one', async () => {
    config.model = 'test-model';
    await api.save(owner, {
      revision: 0,
      enabled: true,
      sources: ['memory'],
      level: 'proactive',
      model: true,
      personalize: true,
      push: true,
    });
    candidates.push({ ...candidates[0], key: 'routine', urgent: false });
    let calls = 0;
    sources.rank = async () => {
      calls++;
      return [1, 0];
    };
    await tick();
    const notified = await db('insight_items').whereNotNull('notified').first('id');
    assert.equal((await api.get(owner, notified.id)).urgent, true);
    assert.equal(calls, 0);
  });

  it('keeps local date anchors across travel and discards them on opt-out', async () => {
    await api.save(owner, { revision: 0, enabled: true, timeZone: 'America/New_York', sources: ['memory'] });
    const observed = now;
    now += day;
    await api.save(owner, { revision: 1, timeZone: 'Europe/Paris' });
    const periods = (await repo.account(owner)).zoneHistory!;
    assert.equal(recordingZone(periods, observed), 'America/New_York');
    assert.equal(recordingZone(periods, now), 'Europe/Paris');
    await api.save(owner, { revision: 2, enabled: false });
    assert.deepEqual((await repo.account(owner)).zoneHistory, []);
  });

  it('does no collection when disabled and exposes no output in shadow mode', async () => {
    await worker.sweep();
    assert.equal(reads, 0);
    await enable();
    channels.toast = true;
    config.enabled = false;
    await worker.sweep();
    assert.equal(reads, 0);
    config.enabled = true;
    config.shadow = true;
    await worker.sweep();
    assert.equal(reads, 1);
    assert.deepEqual((await page()).items, []);
    assert.deepEqual(deliveries, []);
  });
  it('allows revocation during deployment shutdown without discovering or enabling a source', async () => {
    await api.save(owner, { revision: 0, enabled: true, sources: ['memory', 'learned'], push: true });
    config.enabled = false;
    sources.catalog = async () => assert.fail('unexpected discovery');
    assert.equal((await api.catalog(owner)).sources.length, 2);
    const reduced = await api.save(owner, { revision: 1, sources: ['memory'], push: false });
    assert.deepEqual(reduced.sources, ['memory']);
    assert.equal(reduced.push, false);
    await assert.rejects(api.save(owner, { revision: 2, sources: ['learned'] }));
    await assert.rejects(api.save(owner, { revision: 2, push: true }));
    await assert.rejects(api.save(owner, { revision: 2, dailyLimit: 99 }));
    const off = await api.save(owner, { revision: 2, enabled: false });
    assert.deepEqual(off.sources, []);
    assert.equal(off.voice, false);
    assert.deepEqual(channels, { push: false, toast: false });
    await assert.rejects(api.save(owner, { revision: 3, enabled: true }));
  });

  it('blocks new channel permission during a pause and allows turning an existing channel off', async () => {
    await enable();
    config.voiceEnabled = false;
    config.notificationsEnabled = false;
    await assert.rejects(api.save(owner, { revision: 1, toast: true }));
    const updated = await api.save(owner, { revision: 1, voice: false });
    assert.equal(updated.voice, false);
    await assert.rejects(api.save(owner, { revision: 2, voice: true }));
  });

  it('retains initiative choices on read and rejects in-flight detail after revocation', async () => {
    await enable();
    await tick();
    const [item] = (await page()).items;
    let revoke = false;
    sources.initiative = {
      actions: async () => ['allow_checklist_refresh'],
      activity: async () => {
        if (revoke) await api.save(owner, { revision: 1, sources: [] });
        return [];
      },
    } as unknown as NonNullable<Sources['initiative']>;
    const updated = await api.feedback(owner, item.id, { revision: item.revision, action: 'read' });
    assert.ok(updated.actions.includes('allow_checklist_refresh'));
    revoke = true;
    await assert.rejects(api.get(owner, item.id), /changed/);
  });

  it('recovers an abandoned lease, collapses duplicate intake and isolates account and project', async () => {
    await enable();
    assert.equal(await repo.claim(owner, 'abandoned', now), true);
    await tick();
    assert.equal(reads, 0);
    await tick();
    const [item] = (await page()).items;
    await Promise.all(Array.from({ length: 40 }, () => repo.request(owner, now)));
    await Promise.all([worker.sweep(), worker.sweep()]);
    assert.deepEqual(
      (await page()).items.map((x) => x.id),
      [item.id],
    );
    await assert.rejects(api.get('someone-else', item.id));
    assert.equal((await api.list(owner, { projectId: 'private' })).items.length, 0);
    assert.equal(JSON.stringify(await db('insight_items').select()).includes('forecast'), false);
  });
  it('invalidates removed evidence instantly and never replays stale approvals', async () => {
    await enable();
    await tick();
    const [item] = (await page()).items;
    const preview = await api.preview(owner, item.id, { action: 'draft', revision: 1 });
    candidates[0].summary = 'Correction';
    await assert.rejects(api.confirm(owner, item.id, { previewId: preview.id, revision: 1 }));
    await tick();
    const changed = await api.get(owner, item.id);
    assert.equal(changed.revision, 2);
    await assert.rejects(api.feedback(owner, item.id, { revision: 1, action: 'read' }));
    candidates = [];
    await assert.rejects(api.get(owner, item.id));
    await tick();
    assert.equal((await page()).items.length, 0);
  });
  it('only admits an intent once and rejects expired or superseded settings', async () => {
    await enable();
    await tick();
    const [item] = (await page()).items;
    const preview = await api.preview(owner, item.id, { action: 'draft', revision: 1 });
    const act = () => api.confirm(owner, item.id, { previewId: preview.id, revision: 1 });
    await act();
    await assert.rejects(act());
    const next = await api.preview(owner, item.id, { action: 'draft', revision: 1 });
    now += 301000;
    await assert.rejects(api.confirm(owner, item.id, { previewId: next.id, revision: 1 }));
    await assert.rejects(api.save(owner, { revision: 0, enabled: false }));
  });
  it('snoozes until the chosen instant and unsets a mute on undo', async () => {
    await enable();
    await tick();
    const [item] = (await page()).items;
    await api.feedback(owner, item.id, { action: 'snooze', revision: 1, until: iso(now + 90000) });
    assert.equal((await page()).items.length, 0);
    await tick(90000);
    assert.equal((await page()).items.length, 1);
    await api.feedback(owner, item.id, { revision: 2, action: 'mute' });
    assert.equal((await page()).items.length, 0);
    await api.feedback(owner, item.id, { revision: 3, action: 'undo' });
    assert.equal((await page()).items.length, 1);
  });
  it('changes one grant without backfilling or losing another and revokes immediately', async () => {
    await enable();
    await tick();
    await api.save(owner, { revision: 1, sources: ['memory', 'learned'] });
    assert.equal((await page()).items.length, 1);
    await api.save(owner, { revision: 2, sources: ['learned'] });
    assert.equal((await page()).items.length, 0);
    await tick();
    await api.save(owner, { revision: 3, sources: ['memory'] });
    await tick();
    assert.equal((await page()).items.length, 0);
  });
  it('reuses one notification id across uncertain handoff and restart', async () => {
    await enable();
    channels.toast = true;
    sources.notify = async (_, id) => {
      deliveries.push(id);
      if (deliveries.length === 1) throw new Error('network');
    };
    await tick();
    worker = new InsightWorker(repo, sources, config, () => now);
    await tick();
    await tick();
    assert.equal(deliveries.length, 2);
    assert.equal(new Set(deliveries).size, 1);
  });
  it('does not deliver push when an item is withdrawn between the event and provider handoff', async () => {
    await enable();
    channels.push = true;
    const permissions: boolean[] = [];
    sources.notify = async (_user, _id, _target, canPush) => {
      permissions.push(await canPush());
      candidates = [];
      permissions.push(await canPush());
    };
    await tick();
    assert.deepEqual(permissions, [true, false]);
  });

  it('resolves a granted destination without any provider discovery', async () => {
    const access = { id: 'project:p', kind: 'project', label: 'P', description: '' };
    sources.catalog = async (_owner, discover) => {
      assert.equal(discover, false);
      return [access, { ...access, id: 'project:q' }];
    };
    await api.save(owner, { revision: 0, enabled: true, sources: [access.id] });
    assert.deepEqual((await api.catalog(owner, true)).sources, [access]);
  });

  it('processes other owners while one is waiting and bounds account concurrency', async () => {
    // More owners than a single SQL page. Replaying the timer must not read them again.
    const owners = Array.from({ length: 20 }, (_, i) => 'owner-' + i);
    for (const id of owners) {
      await db('users').insert({ id });
      await api.save(id, { revision: 0, enabled: true, sources: ['memory'] });
    }
    const checked: string[] = [];
    let pending = 0;
    let maximum = 0;
    sources.collect = async (a) => {
      checked.push(a.userId);
      maximum = Math.max(maximum, ++pending);
      await new Promise((resolve) => setTimeout(resolve, 30));
      pending--;
      return [];
    };
    await tick();
    await worker.sweep();
    assert.deepEqual(checked.sort(), owners.sort());
    assert.ok(maximum > 1 && maximum <= 3);
    assert.equal(pending, 0);
  });

  it('keeps an unproven category in shadow before promoting it to inbox only', async () => {
    const session = { conversationId: 'regular', sessionId: 'active' };
    await enable();
    channels.push = true;
    await tick();
    assert.equal(deliveries.length, 1);
    const oldId = (await page()).items[0].id;
    config.visibleCategories = parseCategories('dependency, meeting');
    assert.deepEqual((await page()).items, []);
    await assert.rejects(api.get(owner, oldId));
    candidates[0].key = 'next';
    await tick();
    assert.deepEqual((await page()).items, []);
    assert.equal((await api.status(owner)).voiceEnabled, false);
    assert.equal((await api.voice(owner, session)).announcement, null);
    config.visibleCategories = parseCategories('all');
    config.interruptionCategories = parseCategories('none');
    await tick(3700000);
    assert.equal((await page()).items.length, 1);
    assert.equal((await api.status(owner)).notificationsEnabled, false);
    assert.equal((await api.voice(owner, session)).announcement, null);
    assert.equal(deliveries.length, 1);
    config.interruptionCategories = parseCategories('commitment');
    await tick();
    assert.equal(deliveries.length, 2);
    assert.throws(() => parseCategories('commitment,typo'));
  });

  it('keeps account preview independent of the deployment hold and enforces ceilings', async () => {
    await enable();
    const saved = await api.save(owner, {
      revision: 1,
      shadow: true,
      push: true,
      dailyLimit: 80,
      dailyModelLimit: 200,
    });
    assert.equal(saved.dailyLimit, 3);
    assert.equal(saved.dailyModelLimit, 1);
    await tick();
    assert.ok(reads);
    assert.equal((await page()).items.length, 0);
    assert.equal((await api.status(owner)).serverShadow, false);
    assert.equal((await api.status(owner)).shadow, true);
    config.shadow = true;
    await api.save(owner, { revision: 2, shadow: false });
    await tick();
    assert.equal((await api.status(owner)).shadow, true);
    assert.equal((await page()).items.length, 0);
    assert.deepEqual(deliveries, []);
    config.shadow = false;
    await tick();
    assert.equal((await page()).items.length, 1);
    assert.equal(deliveries.length, 1);
  });

  it('holds interruptions through focus, an outage and a busy interval without using the budget', async () => {
    await enable();
    await api.save(owner, {
      revision: 1,
      push: true,
      respectAvailability: true,
      focusUntil: iso(now + 120000),
    });
    await tick();
    assert.equal((await page()).items.length, 1);
    assert.ok((await api.review.quiet(owner, {})).reasons.some((r) => r.code === 'focus'));
    sources.busy = async () => {
      throw new Error('unavailable');
    };
    await tick();
    assert.ok((await api.review.quiet(owner, {})).reasons.some((r) => r.code === 'unknown'));
    sources.busy = async () => true;
    await tick();
    assert.ok((await api.review.quiet(owner, {})).reasons.some((r) => r.code === 'busy'));
    assert.equal(
      (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
      null,
    );
    assert.deepEqual(deliveries, []);
    sources.busy = async () => false;
    await tick();
    await tick();
    assert.equal(deliveries.length, 1);
  });

  it('excludes only the current voice session and rechecks its lease after a slow probe', async () => {
    await enable();
    await api.save(owner, { revision: 1, respectAvailability: true });
    await tick();
    let active = true;
    sources.voiceAllowed = async () => active;
    sources.busy = async (_account, _time, session) => {
      assert.equal(session, 'active');
      active = false;
      return false;
    };
    assert.equal(
      (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
      null,
    );
    assert.equal(active, false);
  });

  it('keeps voice and the inbox available during a notification outage', async () => {
    await enable();
    channels.push = true;
    channels.toast = true;
    config.notificationsEnabled = false;
    const status = await api.status(owner);
    assert.equal(status.notificationsEnabled, false);
    assert.equal(status.voiceEnabled, true);
    await tick();
    assert.deepEqual(deliveries, []);
    assert.equal((await page()).items.length, 1);
    const result = await api.voice(owner, { conversationId: 'regular', sessionId: 'active' });
    assert.ok(result.announcement);
  });

  it('stops voice independently without consuming the notification budget or changing consent', async () => {
    await enable();
    config.voiceEnabled = false;
    const status = await api.status(owner);
    assert.equal(status.notificationsEnabled, true);
    assert.equal(status.voiceEnabled, false);
    await tick();
    const result = await api.voice(owner, { conversationId: 'regular', sessionId: 'active' });
    assert.equal(result.announcement, null);
    assert.equal((await api.settings(owner)).voice, true);
    channels.push = true;
    await tick();
    assert.equal(deliveries.length, 1);
  });

  it('gives the overall delivery switch precedence over both channel switches', async () => {
    await enable();
    channels.push = true;
    config.deliveryEnabled = false;
    config.voiceEnabled = true;
    config.notificationsEnabled = true;
    assert.equal((await api.status(owner)).voiceEnabled, false);
    assert.equal((await api.status(owner)).notificationsEnabled, false);
    await tick();
    const result = await api.voice(owner, { conversationId: 'regular', sessionId: 'active' });
    assert.equal(result.announcement, null);
    assert.deepEqual(deliveries, []);
    assert.equal((await page()).items.length, 1);
  });

  it('rejects Fresh, stale or concurrent voice offers and shares the alert budget', async () => {
    await enable();
    await tick();
    const speak = (conversationId: string, sessionId: string) =>
      api.voice(owner, { conversationId, sessionId });
    assert.equal((await speak('fresh', 'active')).announcement, null);
    assert.equal((await speak('regular', 'ended')).announcement, null);
    const results = await Promise.all([speak('regular', 'active'), speak('regular', 'active')]);
    assert.equal(results.filter((r) => r.announcement).length, 1);
    channels.push = true;
    await tick();
    assert.equal(deliveries.length, 0);
  });
  it('does not reissue cleared suggestions or forget a snooze after a transient source outage', async () => {
    await enable();
    await tick();
    const [item] = (await page()).items;
    await api.feedback(owner, item.id, { revision: 1, action: 'snooze', until: iso(now + 3600000) });
    const kept = candidates;
    candidates = [];
    await tick();
    candidates = kept;
    await tick();
    assert.equal((await page()).items.length, 0);
    await tick(3600000);
    const [current] = (await page()).items;
    await api.feedback(owner, current.id, { revision: current.revision, action: 'dismiss' });
    assert.equal((await api.clear(owner)).cleared, 1);
    await tick();
    assert.equal((await page()).items.length, 0);
  });
  it('blocks repeated fall-back briefings and enforces a single daily budget across modes', async () => {
    await enable();
    await api.save(owner, {
      revision: 1,
      level: 'minimal',
      briefingTime: '12:01',
      dailyLimit: 1,
      toast: true,
    });
    await tick();
    assert.equal(deliveries.length, 1);
    candidates.push({ ...candidates[0], key: 'another' });
    await tick();
    assert.equal(deliveries.length, 1);
    assert.equal(
      (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
      null,
    );
  });
  it('checks the live voice lease again after collecting evidence', async () => {
    await enable();
    await tick();
    let checked = 0;
    sources.voiceAllowed = async () => ++checked === 1;
    assert.equal(
      (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
      null,
    );
    assert.equal(checked, 2);
  });
  it('enforces the deployment limit across time zone and enablement changes', async () => {
    await enable();
    assert.ok(await repo.reserve(owner, 1, 'first', 'model:2026-03-08', 1, now, 0));
    await api.save(owner, { revision: 1, enabled: false });
    await api.save(owner, {
      revision: 2,
      enabled: true,
      timeZone: 'Pacific/Kiritimati',
      sources: ['memory'],
    });
    assert.equal(await repo.reserve(owner, 3, 'second', 'model:2026-03-09', 1, now + 60000, 0), false);
    assert.ok(await repo.reserve(owner, 3, 'third', 'model:2026-03-10', 1, now + day + 1000, 0));
  });
  it('reconciles simulated months with bounded history and no late replay', async () => {
    await enable();
    await tick();
    await tick(8 * day);
    for (let month = 0; month < 6; month++) await tick(31 * day);
    assert.equal((await page()).items.length, 0);
    assert.equal((await db('insight_items').select()).length, 0);
    assert.equal(deliveries.length, 0);
  });
});
