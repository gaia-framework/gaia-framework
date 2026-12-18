import { InsightsTool } from '../ai/InsightsTool.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../core/domain/models/projects/ContextScope.js';
import { briefing, track } from '../../application/continuity/Conversation.js';
import { defaultPolicy, type Policy } from '../../domain/reliability/Policy.js';
import { emptyContinuity } from '../../domain/continuity/Continuity.js';
import * as visits from '../persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import * as initiative from '../persistence/db/knex/migrations/insights/20261213000200_initiative.js';
import * as controls from '../persistence/db/knex/migrations/insights/20261214000100_insight_controls.js';
import * as continuity from '../persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import * as alerts from '../persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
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
    await alerts.up(db);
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
    await alerts.down(db);
    await continuity.down(db);
    await controls.down(db);
    await initiative.down(db);
    await visits.down(db);
    await operations.down(db);
    await down(db);
    await db.destroy();
  });
  const enable = () => api.save(owner, { revision: 0, enabled: true, sources: ['memory'], voice: true });

  describe('opt-in contextual spoken briefings', () => {
    const call = { conversationId: 'regular', sessionId: 'active' };
    async function offered() {
      await enable();
      assert.equal(await api.briefingEnabled(owner), false);
      await api.continuity.update(owner, {
        action: 'settings',
        revision: 1,
        spokenBriefings: true,
        briefingLength: 'detailed',
      });
      assert.equal(await api.briefingEnabled(owner), true);
      candidates.push({ ...candidates[0], key: 'second', summary: 'Inspect test output' });
      await tick();
      assert.deepEqual(await api.voice(owner, { ...call, conversationId: 'fresh', briefing: true }), {
        announcement: null,
      });
      const offer = await api.voice(owner, { ...call, briefing: true });
      assert.ok('offerId' in offer && typeof offer.offerId === 'string');
      assert.equal(offer.count, 2);
      assert.doesNotMatch(JSON.stringify(offer), /forecast|Inspect test output/);
      return { ...call, offerId: offer.offerId, answer: 'accept' as const };
    }
    for (const conflict of ['revision', 'catch-up review']) {
      it('rolls back the entire briefing on a concurrent ' + conflict + ' change', async () => {
        const reply = await offered();
        const input = await repo.intent(owner, reply.offerId);
        assert.ok(input);
        const rows = (await repo.items(owner, personal)).sort((a, b) => a.id.localeCompare(b.id));
        if (conflict === 'revision') rows[1].revision++;
        else await db('insight_items').where({ id: rows[1].id }).update({ reviewedDigest: rows[1].digest });
        assert.equal(
          await repo.acceptBriefing(
            input,
            rows.map((row) => ({ row, urgent: true })),
            now,
          ),
          false,
        );
        assert.ok((await repo.items(owner, personal)).every((row) => row.notified === null));
        assert.ok(!(await repo.intent(owner, reply.offerId))?.used);
      });
    }
    it('binds declines and approvals to the original active call', async () => {
      const reply = await offered();
      sources.voiceAllowed = async () => true;
      for (const change of [{ sessionId: 'other' }, { conversationId: 'other' }]) {
        const other = { ...reply, ...change };
        await api.voice(owner, { ...other, answer: 'decline' });
        assert.deepEqual(await api.voice(owner, other), { announcement: null });
        assert.ok(!(await repo.intent(owner, reply.offerId))?.used);
      }
      assert.ok('briefing' in (await api.voice(owner, reply)));
    });

    it('honors a disabled voice channel on existing calls and still allows opting out', async () => {
      const reply = await offered();
      config.interruptionCategories = ['recommendation'];
      assert.equal((await api.status(owner)).voiceEnabled, false);
      assert.equal(await api.briefingEnabled(owner), false);
      assert.deepEqual(await api.voice(owner, reply), { announcement: null });
      assert.equal((await api.continuity.read(owner, {})).spokenBriefings, true);
      const change = { action: 'settings', revision: 2 } as const;
      await assert.rejects(api.continuity.update(owner, { ...change, spokenBriefings: true }));
      const off = await api.continuity.update(owner, { ...change, spokenBriefings: false });
      assert.equal(off.spokenBriefings, false);
    });

    it('shares the approved set only once across simultaneous answers', async () => {
      const reply = await offered();
      const attempts = await Promise.all([api.voice(owner, reply), api.voice(owner, reply)]);
      const spoken = attempts.filter((r) => 'briefing' in r);
      assert.equal(spoken.length, 1);
      assert.match(JSON.stringify(spoken), /Review forecast/);
      assert.match(JSON.stringify(spoken), /Inspect test output/);
    });
    for (const scenario of ['declined', 'expired', 'revoked', 'changed', 'focus', 'withdrawn'] as const) {
      it('withholds the briefing if ' + scenario, async () => {
        const reply = await offered();
        if (scenario === 'declined') await api.voice(owner, { ...reply, answer: 'decline' });
        if (scenario === 'expired') now += 60001;
        if (scenario === 'revoked') await api.save(owner, { revision: 2, voice: false });
        if (scenario === 'changed') candidates[0].summary = 'Replacement';
        if (scenario === 'focus') await api.save(owner, { revision: 2, focusUntil: iso(now + day) });
        if (scenario === 'withdrawn') sources.voiceAllowed = async () => false;
        assert.deepEqual(await api.voice(owner, reply), { announcement: null });
      });
    }
  });
  it('holds a goal notification until its latest start and does not resend it on the next sweep', async () => {
    candidates = [];
    config.interruptionCategories = ['commitment', 'recommendation'];
    await enable();
    await api.save(owner, {
      revision: 1,
      toast: true,
      level: 'proactive',
      reliability: { ...defaultPolicy(), planning: true, predictiveAlerts: true },
    });
    await api.continuity.update(owner, {
      action: 'save_goal',
      revision: 2,
      title: 'Ship',
      targetAt: '2026-03-09T16:00:00.000Z',
      steps: [{ label: 'Prepare', minutes: 60, done: false }],
      state: 'active',
    });
    now = Date.parse('2026-03-09T12:00:00Z');
    await tick();
    const item = (await page()).items.find((m) => m.title === 'Ship');
    assert.ok(item);
    assert.deepEqual(deliveries, []);
    now = Date.parse('2026-03-09T14:59:00Z');
    await tick(60000);
    const sent = (await page()).items.find((entry) => entry.id === item.id);
    assert.ok(sent?.delivery?.notificationId);
    assert.deepEqual(deliveries, [sent.delivery.notificationId]);
    await tick();
    assert.deepEqual(deliveries, [sent.delivery.notificationId]);
  });

  it('plans with new and revised commitments before sync and never revives cleared evidence', async () => {
    const targetAt = '2026-03-09T16:00:00.000Z';
    const initial = candidates[0];
    initial.confirmedDueAt = '2026-03-09T15:45:00.000Z';
    initial.effortHistory = { minutes: 390, samples: 3 };
    await api.save(owner, {
      revision: 0,
      enabled: true,
      sources: ['memory'],
      reliability: { ...defaultPolicy(), planning: true },
    });
    const saved = await api.continuity.update(owner, {
      revision: 1,
      action: 'save_goal',
      title: 'Ship',
      state: 'active',
      targetAt,
      steps: [{ label: 'Prepare', minutes: 60, done: false }],
    });
    const readPlan = async () => (await api.continuity.read(owner, personal)).situations[0].outlook!;
    const original = saved.situations[0].outlook!;
    // Only seven hours are available. An earlier 6.5-hour commitment leaves
    // thirty minutes for the one-hour goal before the first sync.
    assert.equal(original.status, 'behind');
    assert.equal(original.startBy, undefined);
    await tick();
    assert.equal((await readPlan()).status, original.status);
    candidates = [];
    await tick();
    assert.equal((await readPlan()).startBy, '2026-03-09T15:00:00.000Z');
    candidates = [initial];
    assert.equal((await readPlan()).status, original.status);
    await tick();
    const item = (await page()).items.find((entry) => entry.title === initial.title)!;
    await api.continuity.update(owner, {
      revision: saved.revision,
      action: 'situation_link',
      decision: 'confirm',
      id: saved.goals[0].id,
      itemId: item.id,
    });
    // A provider outage can let the original row expire before a revised
    // deadline arrives. The owner's confirmed relationship still applies.
    await db('insight_items')
      .where({ id: item.id })
      .update({ state: 'expired', expires: now - 1 });
    initial.effortHistory = { minutes: 60, samples: 3 };
    initial.summary = 'Changed commitment time';
    initial.confirmedDueAt = '2026-03-09T11:00:00.000Z';
    const current = await readPlan();
    assert.equal(current.startBy, '2026-03-09T15:00:00.000Z');
    assert.ok(current.risks.some((risk) => risk.includes('due before this goal')));
    assert.deepEqual(current.evidenceIds, []);
    await tick();
    assert.deepEqual((await readPlan()).evidenceIds, [item.id]);
    const updated = (await page()).items.find((entry) => entry.id === item.id)!;
    await api.feedback(owner, item.id, { action: 'dismiss', revision: updated.revision });
    assert.equal((await api.clear(owner)).cleared, 1);
    const cleared = await readPlan();
    assert.ok(!cleared.risks.some((risk) => risk.includes('due before this goal')));
    assert.deepEqual(cleared.evidenceIds, []);
  });

  it('can schedule manual milestones with no connected sources and no background delivery', async () => {
    await api.save(owner, {
      revision: 0,
      enabled: true,
      sources: [],
      reliability: { ...defaultPolicy(), planning: true },
    });
    const saved = await api.continuity.update(owner, {
      revision: 1,
      action: 'save_goal',
      title: 'Local planning',
      state: 'active',
      targetAt: '2026-03-09T16:00:00.000Z',
      steps: [{ label: 'Review', minutes: 60, done: false }],
    });
    assert.equal(saved.situations[0].outlook?.startBy, '2026-03-09T15:00:00.000Z');
    await tick();
    assert.equal(reads, 0);
    assert.equal(deliveries.length, 0);
  });

  it('persists planning hours through other edits, replans immediately and protects competing device writes', async () => {
    await enable();
    await api.save(owner, {
      revision: 1,
      reliability: { ...defaultPolicy(), planning: true, predictiveAlerts: true },
    });
    const read = () => api.continuity.read(owner, personal);
    const targetAt = '2026-03-15T12:00:00.000Z';
    const initial = await api.continuity.update(owner, {
      revision: 2,
      action: 'save_goal',
      title: 'Weekend handoff',
      state: 'active',
      targetAt,
      steps: [{ label: 'Prepare slides', minutes: 90, done: false }],
    });
    assert.equal(initial.situations[0].outlook?.startBy, '2026-03-13T15:30:00.000Z');
    const workSchedule = [{ day: 7, start: '08:30', end: '11:15' }];
    const apply = () => api.continuity.update(owner, { revision: 3, action: 'settings', workSchedule });
    const result = await apply();
    assert.equal(result.situations[0].outlook?.startBy, '2026-03-15T09:45:00.000Z');
    assert.equal(result.situations[0].outlook?.targetAt, targetAt);
    await assert.rejects(apply(), /changed/);
    await api.continuity.update(owner, { revision: 4, action: 'settings', smartCatchUp: true });
    await tick();
    assert.deepEqual((await read()).workSchedule, workSchedule);
    assert.deepEqual((await repo.account(owner)).continuity?.workSchedule, workSchedule);
    const restored = await api.continuity.update(owner, {
      revision: 5,
      action: 'settings',
      workSchedule: initial.workSchedule,
    });
    assert.equal(restored.situations[0].outlook?.startBy, initial.situations[0].outlook?.startBy);
  });

  it('saves a working week and account zone atomically and rejects stale device edits', async () => {
    await api.save(owner, {
      revision: 0,
      enabled: true,
      sources: [],
      timeZone: 'UTC',
      reliability: { ...defaultPolicy(), planning: true },
    });
    const initial = await api.continuity.read(owner, personal);
    const workSchedule = [{ day: 1, start: '22:00', end: '04:15' }];
    now += 1000;
    const timeZone = 'America/New_York';
    const saved = await api.continuity.update(owner, {
      action: 'settings',
      revision: initial.revision,
      timeZone,
      workSchedule,
    });
    assert.equal(saved.revision, initial.revision + 1);
    assert.equal(saved.timeZone, timeZone);
    await assert.rejects(
      api.continuity.update(owner, {
        action: 'settings',
        revision: initial.revision,
        timeZone: 'Asia/Tokyo',
        workSchedule: initial.workSchedule,
      }),
      /changed/,
    );
    await assert.rejects(api.save(owner, { revision: initial.revision, timeZone: 'UTC' }), /changed/);
    const account = await repo.account(owner);
    assert.equal(account.settings.timeZone, timeZone);
    assert.deepEqual(account.continuity?.workSchedule, workSchedule);
    assert.equal(recordingZone(account.zoneHistory!, now - 1), 'UTC');
    assert.equal(recordingZone(account.zoneHistory!, now), timeZone);
    const other = await api.continuity.update(owner, {
      action: 'settings',
      revision: saved.revision,
      smartCatchUp: true,
    });
    assert.equal(other.timeZone, timeZone);
    assert.deepEqual(other.workSchedule, workSchedule);
  });

  it('keeps local working hours when the owner changes time zones and leaves the deadline and quiet time alone', async () => {
    const targetAt = '2026-03-10T20:00:00.000Z';
    const workSchedule = [{ day: 1, start: '22:00', end: '05:15' }];
    await api.save(owner, {
      revision: 0,
      enabled: true,
      sources: [],
      timeZone: 'America/New_York',
      quietStart: '21:30',
      quietEnd: '06:15',
      reliability: { ...defaultPolicy(), planning: true },
    });
    await api.continuity.update(owner, { revision: 1, action: 'settings', workSchedule });
    const initial = await api.continuity.update(owner, {
      revision: 2,
      action: 'save_goal',
      title: 'Overnight handoff',
      targetAt,
      state: 'active',
      steps: [{ label: 'Prepare report', minutes: 60, done: false }],
    });
    assert.equal(initial.situations[0].outlook?.startBy, '2026-03-10T08:15:00.000Z');
    await api.save(owner, { revision: 3, timeZone: 'Asia/Kathmandu' });
    const moved = await api.continuity.read(owner, personal);
    assert.equal(moved.situations[0].outlook?.startBy, '2026-03-09T22:30:00.000Z');
    assert.equal(moved.situations[0].outlook?.targetAt, targetAt);
    assert.deepEqual(moved.workSchedule, workSchedule);
    const { settings } = await repo.account(owner);
    assert.equal(settings.quietStart, '21:30');
    assert.equal(settings.quietEnd, '06:15');
  });

  it('replans an ordered goal after a lost day, completion and recovery, without moving the target', async () => {
    await enable();
    await api.save(owner, {
      revision: 1,
      reliability: { ...defaultPolicy(), planning: true, predictiveAlerts: true },
    });
    const steps = [
      { label: 'Prepare release', minutes: 480, done: false },
      { label: 'Run tests', minutes: 960, done: false },
    ];
    const targetAt = '2026-03-13T17:00:00.000Z';
    const initial = await api.continuity.update(owner, {
      revision: 2,
      action: 'save_goal',
      title: 'Ship',
      targetAt,
      steps,
      state: 'active',
    });
    const id = initial.goals[0].id;
    const read = async () => (await api.continuity.read(owner, personal)).situations[0].outlook;
    assert.equal(initial.situations[0].outlook?.startBy, '2026-03-11T09:00:00.000Z');
    await tick();
    assert.ok((await page()).items.some((m) => m.title === 'Ship'));
    now = Date.parse('2026-03-12T08:00:00Z');
    await tick();
    assert.equal((await read())?.status, 'behind');
    const history = async () =>
      (await api.continuity.read(owner, personal)).situations[0].history.map((event) => event.detail);
    assert.ok((await history()).some((text) => text.includes('Remaining steps no longer fit')));
    await api.continuity.update(owner, {
      action: 'save_goal',
      revision: 3,
      id,
      title: 'Ship',
      state: 'active',
      steps: steps.map(({ label }, i) => ({ label, done: i === 0 })),
    });
    await tick();
    const next = await read();
    assert.ok((await history()).some((text) => text.includes('Remaining steps fit again')));
    assert.equal(next?.startBy, '2026-03-12T09:00:00.000Z');
    assert.equal(next?.milestones[0].minutes, 960);
    assert.equal(next?.targetAt, targetAt);
    await api.continuity.update(owner, {
      action: 'save_goal',
      revision: 4,
      id,
      title: 'Ship',
      state: 'active',
      targetAt: null,
      steps,
    });
    assert.equal(await read(), undefined);
  });

  describe('deadline protection under competing delivery constraints', () => {
    const configure = (policy: Partial<Policy>, prefs: Partial<ReturnType<typeof defaults>> = {}) =>
      api.save(owner, {
        revision: 0,
        enabled: true,
        sources: ['memory'],
        toast: true,
        reliability: { ...defaultPolicy(), ...policy },
        ...prefs,
      });
    const deadline = (key: string, minutes: number): Candidate => ({
      ...candidates[0],
      key,
      confirmedDueAt: iso(now + minutes * 60000),
      expiresAt: iso(now + minutes * 60000),
      urgent: minutes <= 30,
    });
    const protect = async () => {
      const first = (await page()).items[0];
      return api.response(owner, first.id, { revision: first.revision, action: 'protect' });
    };
    it('accepts responses exactly when a snooze expires, even before another worker sweep', async () => {
      await configure({});
      candidates = [deadline('due', 120)];
      await tick();
      const [item] = (await page()).items;
      const until = now + 90000;
      const paused = await api.feedback(owner, item.id, {
        revision: item.revision,
        action: 'snooze',
        until: iso(until),
      });
      now = until - 1;
      const protectItem = () =>
        api.response(owner, item.id, { revision: paused.revision, action: 'protect' });
      await assert.rejects(protectItem, /active insight/);
      now = until;
      const resumed = await api.get(owner, item.id);
      assert.equal(resumed.state, 'active');
      assert.equal(resumed.delivery?.canProtect, true);
      const protectedItem = await protectItem();
      assert.equal(protectedItem.delivery?.protected, true);
      const result = await api.response(owner, item.id, {
        revision: protectedItem.revision,
        action: 'acknowledge',
      });
      assert.equal(result.delivery?.stage, 'acknowledged');
    });

    it('keeps an unchanged protected deadline through a source outage without replaying a receipt', async () => {
      await configure({});
      candidates = [deadline('renew', 100)];
      await tick();
      const item = await protect();
      await api.feedback(owner, item.id, { revision: item.revision, action: 'read' });
      const [original] = candidates;
      candidates = [];
      await tick();
      assert.equal((await page()).items.length, 0);
      candidates = [{ ...original, urgent: true }];
      await tick(70 * 60000);
      const restored = await api.get(owner, item.id);
      assert.equal(restored.delivery?.protected, true);
      assert.equal(restored.delivery?.attempts, 1);
      assert.deepEqual(deliveries, [restored.delivery?.notificationId]);
      await api.response(owner, item.id, { action: 'acknowledge', revision: restored.revision });
      candidates = [];
      await tick();
      candidates = [{ ...original, urgent: true }];
      await tick();
      const again = await api.get(owner, item.id);
      assert.equal(again.delivery?.acknowledged, true);
      assert.equal(again.delivery?.notificationId, undefined);
      assert.equal(deliveries.length, 1);
      candidates = [deadline('renew', 120)];
      await tick();
      const moved = await api.get(owner, item.id);
      assert.equal(moved.delivery?.protected, false);
      assert.equal(moved.delivery?.acknowledged, false);
    });

    it('dispatches concurrent urgent items once and stops at the physical allowance', async () => {
      await configure({ bypassCooldown: true, reserve: 2 }, { dailyLimit: 2 });
      candidates = [deadline('later', 25), deadline('early', 18), deadline('last', 30)];
      await Promise.all([worker.sweep(), worker.sweep()]);
      assert.equal(new Set(deliveries).size, 2);
      assert.equal((await page()).items.length, 3);
      assert.equal(
        (await page()).items.find((x) => x.confirmedDueAt === candidates[2].confirmedDueAt)?.delivery
          ?.attempts,
        0,
      );
      await tick();
      assert.equal(deliveries.length, 2);
      assert.equal((await api.review.quiet(owner, {})).eligible, 0);
    });
    it('reserves the final routine slot and bypasses a recent routine alert only when authorized', async () => {
      await configure({ reserve: 1, bypassCooldown: true }, { level: 'proactive', dailyLimit: 2 });
      candidates = [deadline('earlier', 200)];
      await tick();
      candidates.push(deadline('another', 240));
      await tick(3600001);
      assert.equal(deliveries.length, 1);
      assert.ok((await api.review.quiet(owner, {})).reasons.some((x) => x.code === 'reserved'));
      candidates.push(deadline('urgent', 15));
      await tick();
      assert.equal(deliveries.length, 2);
    });
    it('counts an urgent alert against the shared limit without reserving that slot twice', async () => {
      await configure({ reserve: 1, bypassCooldown: true }, { level: 'proactive', dailyLimit: 2 });
      candidates = [deadline('urgent', 15)];
      await tick();
      candidates = [deadline('routine', 200)];
      await tick(3600001);
      assert.equal(deliveries.length, 2);
      candidates.push(deadline('next', 15));
      await tick();
      assert.equal(deliveries.length, 2);
    });
    it('keeps an older device receipt from obscuring the latest voice offer', async () => {
      await configure(
        { criticalCategories: ['commitment'], retryLimit: 1, retryMinutes: 5, bypassCooldown: true },
        { voice: true },
      );
      candidates = [deadline('voice', 25)];
      await tick();
      const item = (await page()).items[0];
      await api.response(owner, item.id, {
        revision: item.revision,
        action: 'received',
        notificationId: deliveries[0],
      });
      const received = await api.get(owner, item.id);
      assert.equal(received.revision, item.revision);
      assert.equal(received.revisions[0].revision, item.revision);
      now += 310000;
      assert.ok((await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement);
      assert.equal((await api.get(owner, item.id)).delivery?.stage, 'voice_offered');
    });
    it('lets an urgent event follow a routine alert in the same hour', async () => {
      await configure({ bypassCooldown: true }, { level: 'proactive' });
      candidates = [deadline('routine', 120)];
      await tick();
      candidates.push(deadline('urgent', 8));
      await tick();
      assert.equal(deliveries.length, 2);
    });
    it('keeps a read and reviewed deadline eligible at the urgency transition, then honors acknowledgment across devices', async () => {
      await configure({ retryMinutes: 5, retryLimit: 2, bypassCooldown: true }, { voice: true });
      candidates = [deadline('later', 40)];
      await tick();
      const protectedItem = await protect();
      await api.feedback(owner, protectedItem.id, { revision: protectedItem.revision, action: 'read' });
      await tick();
      assert.equal(deliveries.length, 0);
      candidates[0].urgent = true;
      await tick(9 * 60000);
      const item = await api.get(owner, protectedItem.id);
      assert.equal(item.priority, 'critical');
      assert.equal(deliveries.length, 1);
      await assert.rejects(
        api.response('other', item.id, { action: 'acknowledge', revision: item.revision }),
      );
      const ack = await api.response(owner, item.id, { action: 'acknowledge', revision: item.revision });
      assert.ok(ack.read && ack.delivery?.acknowledged);
      await assert.rejects(api.response(owner, item.id, { action: 'protect', revision: item.revision }));
      await tick(6 * 60000);
      assert.equal(deliveries.length, 1);
      assert.equal(
        (await api.voice(owner, { conversationId: 'regular', sessionId: 'active' })).announcement,
        null,
      );
    });
    for (const allowBusy of [false, true]) {
      it(
        'holds through a short meeting and respects the owner when a meeting outlasts a deadline ' +
          allowBusy,
        async () => {
          await configure({ allowBusy, bypassCooldown: true }, { respectAvailability: true });
          sources.busy = async () => true;
          candidates = [deadline('first', 5), deadline('second', 20)];
          await tick();
          assert.equal(deliveries.length, allowBusy ? 2 : 0);
          sources.busy = async () => false;
          await tick(6 * 60000);
          assert.equal(deliveries.length, allowBusy ? 2 : 1);
        },
      );
    }
    it('respects focus, unknown availability and opt-in quiet overrides, including voice', async () => {
      await configure(
        { criticalCategories: ['commitment'], allowBusy: true, criticalQuiet: true },
        {
          quietStart: '11:00',
          quietEnd: '15:00',
          respectAvailability: true,
          focusUntil: iso(now + 2 * 60000),
          voice: true,
        },
      );
      candidates = [deadline('protected', 24)];
      const offer = () => api.voice(owner, { sessionId: 'active', conversationId: 'regular' });
      sources.busy = async () => true;
      await tick();
      assert.equal((await offer()).announcement, null);
      sources.busy = async () => {
        throw new Error('offline');
      };
      await tick(120000);
      assert.equal(deliveries.length, 0);
      assert.equal((await offer()).announcement, null);
      sources.busy = async () => true;
      assert.equal((await api.review.quiet(owner, {})).eligible, 1);
      assert.ok((await offer()).announcement);
      await tick();
      assert.equal(deliveries.length, 0);
    });
    it('reuses the same reservation after dispatch failure, reports provider state and bounds follow-ups', async () => {
      await configure(
        { criticalSources: ['memory'], retryMinutes: 5, retryLimit: 1, bypassCooldown: true },
        { push: true },
      );
      candidates = [deadline('retry', 26)];
      sources.notify = async (_user, id, _item, check, report) => {
        assert.ok(await check());
        deliveries.push(id);
        if (deliveries.length === 1) throw new Error('Worker terminated');
        report?.(deliveries.length === 2 ? 'unavailable' : 'accepted');
      };
      await tick();
      await tick();
      assert.equal(deliveries.length, 2);
      assert.equal(deliveries[0], deliveries[1]);
      assert.equal((await page()).items[0].delivery?.stage, 'unavailable');
      await tick(4 * 60000);
      assert.equal(deliveries.length, 2);
      await tick();
      const item = (await page()).items[0];
      assert.equal(item.delivery?.stage, 'accepted');
      assert.equal(item.delivery?.attempts, 2);
      assert.notEqual(deliveries[2], deliveries[1]);
      await assert.rejects(
        api.response(owner, item.id, {
          revision: item.revision,
          action: 'received',
          notificationId: deliveries[0],
        }),
      );
      await tick(6 * 60000);
      assert.equal(deliveries.length, 3);
    });
    it('never sends a protected deadline after revocation, or when marked covered', async () => {
      const p = await configure({ bypassCooldown: true });
      candidates = [deadline('later', 48)];
      await tick();
      await protect();
      candidates[0].urgent = true;
      candidates[0].covered = true;
      await tick(20 * 60000);
      assert.equal(deliveries.length, 0);
      await api.save(owner, { revision: p.revision, sources: [] });
      delete candidates[0].covered;
      await tick();
      assert.equal(deliveries.length, 0);
    });
    it('records every owner reaction in revision history without storing the rating', async () => {
      await configure({ learnOutcomes: true }, { personalize: true });
      candidates = [deadline('history', 55)];
      await tick();
      const first = (await page()).items[0];
      let revision = first.revision;
      for (const [action, reason] of [
        ['protect', 'deadline_protected'],
        ['unprotect', 'deadline_unprotected'],
        ['useful', 'alert_feedback_changed'],
        ['clear_outcome', 'alert_feedback_changed'],
        ['acknowledge', 'acknowledged'],
      ] as const) {
        await api.response(owner, first.id, { revision, action });
        const latest = await api.get(owner, first.id);
        assert.equal(latest.revision, revision + 1);
        assert.equal(latest.revisions[0].revision, latest.revision);
        assert.equal(latest.revisions[0].reason, reason);
        revision = latest.revision;
      }
    });

    describe('predictive alert timing', () => {
      const predictive = { planning: true, predictiveAlerts: true, effortMinutes: 45 };
      const grants = ['memory', 'calendar:work'];
      const project = { projectId: 'selected', assistantId: null };
      const meeting = (): Candidate => ({
        ...candidates[0],
        kind: 'meeting',
        classification: 'verified',
        key: 'busy',
        summary: 'Preparing for an appointment',
        evidence: [
          { source: 'calendar:work', label: 'Owner', excerpt: 'Do not disclose', observedAt: iso(start) },
        ],
        urgent: false,
        expiresAt: iso(start + 60 * 60000),
        meetingEnd: iso(start + 225 * 60000),
      });
      beforeEach(() => {
        sources.catalog = async () =>
          [...grants, 'project:selected'].map((id) => ({ id, label: id, description: id, kind: 'memory' }));
        candidates = [deadline('notes', 240), meeting()];
      });

      it('sends one advisory at 12:15, preserving identity, urgency and the 4 PM deadline', async () => {
        await configure(predictive, { sources: grants });
        await tick(60000);
        const first = (await page()).items.find((item) => item.kind === 'commitment')!;
        assert.match(first.planningNote!, /12:15 PM/);
        assert.ok((await api.review.quiet(owner, {})).reasons.some((reason) => reason.code === 'planned'));
        assert.equal(deliveries.length, 0);
        await tick(14 * 60000);
        const offered = await api.get(owner, first.id);
        assert.equal(offered.revision, first.revision);
        assert.equal(offered.priority, 'important');
        assert.equal(offered.urgent, false);
        assert.equal(offered.confirmedDueAt, iso(start + 240 * 60000));
        assert.equal(offered.delivery?.attempts, 1);
        candidates[0].urgent = true;
        await tick(200 * 60000);
        assert.equal(deliveries.length, 1);
      });

      it('rechecks live bookings before notification and again before push', async () => {
        await configure(predictive, { sources: grants, push: true });
        let checked = false;
        sources.collect = async () => (++reads === 2 ? [candidates[0]] : candidates);
        await tick(15 * 60000);
        assert.deepEqual(deliveries, []);
        sources.notify = async (_, _id, _target, canPush) => {
          candidates = [candidates[0]];
          assert.equal(await canPush(), false);
          checked = true;
        };
        await tick();
        assert.ok(checked);
      });

      it('keeps owner-protected, read deadlines for their exact urgency transition', async () => {
        await configure(predictive, { sources: grants });
        await tick();
        const first = (await page()).items.find((item) => item.kind === 'commitment')!;
        const protectedRow = await api.response(owner, first.id, {
          revision: first.revision,
          action: 'protect',
        });
        await api.feedback(owner, first.id, { revision: protectedRow.revision, action: 'read' });
        await tick(15 * 60000);
        assert.equal(deliveries.length, 0);
        candidates[0].urgent = true;
        await tick(195 * 60000);
        assert.equal(deliveries.length, 1);
        assert.equal((await api.get(owner, first.id)).priority, 'critical');
      });

      it('requires the planning grant before predictive alerts can be enabled', async () => {
        await assert.rejects(configure({ predictiveAlerts: true }), /Enable deadline planning/);
      });

      for (const block of [
        'shadow',
        'minimal',
        'no channel',
        'quiet',
        'busy',
        'focus',
        'reserve',
        'category',
        'covered',
        'revoked',
        'prediction off',
      ]) {
        it('respects ' + block + ' for a predicted start', async () => {
          sources.busy = async () => block === 'busy';
          const saved = await configure(
            {
              ...predictive,
              reserve: block === 'reserve' ? 1 : 0,
              predictiveAlerts: block !== 'prediction off',
            },
            {
              sources: grants,
              dailyLimit: 1,
              respectAvailability: true,
              shadow: block === 'shadow',
              toast: block !== 'no channel',
              level: block === 'minimal' ? 'minimal' : 'balanced',
              quietStart: block === 'quiet' ? '12:00' : '22:00',
              focusUntil: block === 'focus' ? iso(start + 3600000) : null,
            },
          );
          if (block === 'category') config.interruptionCategories = ['failure'];
          if (block === 'covered') candidates[0].covered = true;
          if (block === 'revoked') await api.save(owner, { revision: saved.revision, sources: ['memory'] });
          await tick(15 * 60000);
          assert.equal(deliveries.length, 0);
          assert.equal((await db('insight_reservations')).length, 0);
          assert.equal((await api.review.quiet(owner, {})).eligible, 0);
        });
      }

      it('protects the cooldown across approved destinations without disclosing their information', async () => {
        sources.destinations = async () => [personal, project];
        await configure(
          { ...predictive, alertProjects: ['selected'] },
          { sources: ['memory', 'project:selected'], dailyLimit: 3, level: 'proactive' },
        );
        candidates = [
          { ...candidates[0], confirmedDueAt: undefined, urgent: false },
          { ...deadline('private', 60), ...project, summary: 'Undisclosed work' },
        ];
        await tick(60000);
        const why = await api.review.quiet(owner, {});
        assert.ok(why.reasons.some((reason) => reason.code === 'forecast'));
        assert.doesNotMatch(JSON.stringify(why), /Undisclosed|private|selected/);
        assert.equal(deliveries.length, 0);
        await tick(14 * 60000);
        const [item] = (await api.list(owner, { projectId: project.projectId })).items;
        assert.deepEqual(deliveries, [item.delivery?.notificationId]);
        assert.equal((await page()).items[0].delivery?.attempts, 0);
      });

      it('protects the last ordinary slot for the estimate alongside the urgent reserve', async () => {
        await configure({ ...predictive, reserve: 1 }, { dailyLimit: 2, level: 'proactive' });
        candidates = [
          { ...candidates[0], confirmedDueAt: undefined, urgent: false },
          deadline('forecast', 175),
        ];
        await tick();
        assert.equal(deliveries.length, 0);
        const why = await api.review.quiet(owner, {});
        assert.ok(why.reasons.some((reason) => reason.code === 'forecast'));
        await tick(130 * 60000);
        const forecast = (await page()).items.find((item) => item.confirmedDueAt);
        assert.deepEqual(deliveries, [forecast?.delivery?.notificationId]);
        await tick(61 * 60000);
        candidates.push(deadline('urgent', 15));
        await tick();
        assert.equal(deliveries.length, 2);
      });

      it('saves multiple remaining slots, releasing one when a commitment is acknowledged', async () => {
        await configure(predictive, { dailyLimit: 2, level: 'proactive' });
        candidates = [
          { ...candidates[0], confirmedDueAt: undefined, urgent: false },
          deadline('a', 150),
          deadline('b', 240),
        ];
        await tick();
        assert.equal(deliveries.length, 0);
        const item = (await page()).items.find((x) => x.confirmedDueAt)!;
        await api.response(owner, item.id, { action: 'acknowledge', revision: item.revision });
        await tick();
        assert.equal(deliveries.length, 1);
      });

      it('never delays an urgent interruption to save forecast capacity', async () => {
        await configure(predictive, { dailyLimit: 1 });
        candidates = [deadline('urgent', 10), deadline('future', 60)];
        await tick();
        assert.deepEqual(deliveries, [(await page()).items[0].delivery?.notificationId]);
      });

      it('defers an approved topic only outside briefings, never at the last opportunity', async () => {
        const prefs = await configure(
          { ...predictive, learnOutcomes: true },
          {
            sources: grants,
            level: 'proactive',
            personalize: true,
            briefingTime: '14:00',
          },
        );
        const next = { ...emptyContinuity(), briefingTopics: [{ ...personal, kind: 'commitment' as const }] };
        assert.ok(
          await repo.save(await repo.account(owner), { ...prefs, revision: 2 }, now, undefined, { next }),
        );
        candidates.push({ ...candidates[0], key: 'routine', confirmedDueAt: undefined });
        await tick(60000);
        assert.ok(
          (await api.review.quiet(owner, {})).reasons.some((reason) => reason.code === 'topicBriefing'),
        );
        await tick(14 * 60000);
        assert.equal(deliveries.length, 1);
        await tick(105 * 60000);
        assert.equal(deliveries.length, 2);
      });
    });

    describe('shared alert budget across destinations', () => {
      const project = { projectId: 'first', assistantId: null };
      const grants = ['memory', 'project:first'];
      beforeEach(() => {
        sources.destinations = async () => [personal, project];
        sources.catalog = async () =>
          grants.map((id) => ({ id, label: id, description: id, kind: 'memory' }));
      });

      for (const competitor of ['routine', 'urgent']) {
        it(
          'protects an approaching project deadline ahead of ' + competitor + ' Personal alerts',
          async () => {
            const urgent = competitor === 'urgent';
            const saved = await configure(
              { alertProjects: ['first'], reserve: urgent ? 1 : 0, bypassCooldown: urgent },
              { sources: grants, dailyLimit: 1 },
            );
            candidates = [{ ...deadline('renewal', 40), ...project }];
            await tick();
            const [item] = (await api.list(owner, { projectId: project.projectId })).items;
            await api.response(owner, item.id, { revision: item.revision, action: 'protect' });
            await api.save(owner, { revision: saved.revision, level: 'proactive' });
            const other = urgent
              ? { ...deadline('personal', 59), ...personal, urgent: true }
              : {
                  ...candidates[0],
                  ...personal,
                  key: 'personal',
                  confirmedDueAt: undefined,
                  urgent: false,
                  expiresAt: iso(start + day),
                };
            candidates = [{ ...candidates[0], urgent: true }, other];
            await tick(29 * 60000);
            const deadlineItem = await api.get(owner, item.id);
            assert.equal(deadlineItem.priority, 'critical');
            assert.equal(deadlineItem.delivery?.protected, true);
            assert.equal(deadlineItem.delivery?.attempts, 1);
            assert.equal((await page()).items[0].delivery?.attempts, 0);
            assert.deepEqual(deliveries, [deadlineItem.delivery?.notificationId]);
          },
        );
      }

      for (const scheduled of [true, false]) {
        it(
          'targets only the selected project item during ' + (scheduled ? 'a briefing' : 'smart catch-up'),
          async () => {
            const saved = await configure(
              { alertProjects: ['first'] },
              {
                sources: grants,
                level: scheduled ? 'minimal' : 'proactive',
                timeZone: 'UTC',
                briefingTime: scheduled ? '12:00' : null,
              },
            );
            await api.continuity.update(owner, {
              revision: saved.revision,
              action: 'settings',
              smartCatchUp: true,
            });
            candidates = [
              { ...deadline('first-review', 120), ...project },
              { ...deadline('second-review', 180), ...project },
            ];
            const targets: (string | null)[] = [];
            sources.notify = async (_, id, target) => {
              targets.push(target);
              assert.ok(target);
              const card = await api.get(owner, target);
              assert.equal(card.projectId, project.projectId);
              assert.equal(card.delivery?.notificationId, id);
            };
            await tick();
            const rows = await repo.items(owner, project);
            assert.equal(targets.length, 1);
            assert.ok(targets[0]);
            assert.equal(rows.find((row) => row.id === targets[0])?.notified, now);
            assert.equal(rows.find((row) => row.id !== targets[0])?.notified, null);
            assert.equal((await page()).items.length, 0);
            await tick();
            assert.equal(targets.length, 1);
          },
        );
      }

      it('respects an explicit topic when routine Personal and project alerts compete', async () => {
        await configure(
          { alertProjects: ['first'], priorities: ['Orchid renewal'] },
          { sources: grants, dailyLimit: 1, level: 'proactive' },
        );
        candidates = [
          { ...deadline('first', 100), title: 'Review plans' },
          { ...deadline('second', 120), ...project, title: 'Orchid renewal' },
        ];
        await tick();
        const [chosen] = (await api.list(owner, { projectId: project.projectId })).items;
        assert.equal(chosen.delivery?.attempts, 1);
        assert.deepEqual(deliveries, [chosen.delivery?.notificationId]);
        assert.equal((await page()).items[0].delivery?.attempts, 0);
      });

      it('interleaves urgent deadlines by time when several interruptions are allowed', async () => {
        await configure(
          { alertProjects: ['first'], bypassCooldown: true },
          { sources: grants, dailyLimit: 2 },
        );
        candidates = [
          deadline('personal-first', 10),
          deadline('personal-last', 25),
          { ...deadline('project-between', 15), ...project },
        ];
        await tick();
        const [first, last] = (await page()).items;
        const [middle] = (await api.list(owner, { projectId: project.projectId })).items;
        assert.deepEqual(deliveries, [first.delivery?.notificationId, middle.delivery?.notificationId]);
        assert.equal(last.delivery?.attempts, 0);
      });

      it('still sends an eligible alert when another destination fails revalidation', async () => {
        await configure({ alertProjects: ['first'] }, { sources: grants, dailyLimit: 1 });
        candidates = [deadline('personal', 25), { ...deadline('earliest', 10), ...project }];
        let projectReads = 0;
        sources.collect = async (_, scope) => {
          if (scope.projectId && ++projectReads > 1) throw new Error('Project unavailable');
          return candidates;
        };
        await tick();
        assert.equal(projectReads, 2);
        assert.deepEqual(deliveries, [(await page()).items[0].delivery?.notificationId]);
        assert.equal((await repo.items(owner, project))[0].notified, null);
        assert.ok((await db('insight_accounts').where({ userId: owner }).first()).failed);
      });

      it('keeps routine model ranking and catch-up batches inside the selected destination', async () => {
        config.model = 'test-model';
        config.dailyModelLimit = 2;
        const saved = await configure(
          { alertProjects: ['first'] },
          { sources: grants, model: true, level: 'proactive' },
        );
        await api.continuity.update(owner, {
          revision: saved.revision,
          action: 'settings',
          smartCatchUp: true,
        });
        const ranked: (string | null)[][] = [];
        sources.rank = async (_, items) => {
          ranked.push(items.map((item) => item.projectId));
          return [0, 1];
        };
        candidates = [
          deadline('personal-first', 60),
          deadline('personal-second', 80),
          { ...deadline('project-first', 65), ...project },
          { ...deadline('project-second', 85), ...project },
        ];
        await tick();
        assert.deepEqual(ranked, [[null, null]]);
        assert.equal(deliveries.length, 1);
        assert.deepEqual(
          (await repo.items(owner, personal)).map((row) => row.notified),
          [now, now],
        );
        assert.deepEqual(
          (await repo.items(owner, project)).map((row) => row.notified),
          [null, null],
        );
        await tick(3600000);
        assert.deepEqual(ranked, [
          [null, null],
          ['first', 'first'],
        ]);
        assert.equal(deliveries.length, 2);
      });
    });

    it('limits project interruptions to the selected project and never uses assistant evidence', async () => {
      const destinations = [
        { projectId: 'first', assistantId: null },
        { projectId: 'second', assistantId: null },
        { projectId: 'first', assistantId: 'one' },
      ];
      sources.destinations = async () => destinations;
      sources.catalog = async () =>
        ['memory', 'project:first', 'project:second', 'assistant:one'].map((id) => ({
          id,
          label: id,
          description: id,
          kind: 'memory',
        }));
      await configure(
        { alertProjects: ['first'], criticalSources: ['memory'], bypassCooldown: true },
        { sources: ['memory', 'project:first', 'project:second', 'assistant:one'] },
      );
      candidates = destinations.map((scope, i) => ({ ...deadline('case' + i, 20), ...scope }));
      await tick();
      assert.equal(deliveries.length, 1);
      assert.equal((await repo.items(owner, destinations[0]))[0].notified, now);
      assert.equal((await repo.items(owner, destinations[1]))[0].notified, null);
      assert.equal((await repo.items(owner, destinations[2]))[0].notified, null);
    });
  });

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

  describe('persistent situations across visits and devices', () => {
    const read = () => api.continuity.read(owner, personal);
    const save = {
      action: 'save_goal',
      title: 'Observatory briefing',
      state: 'active',
      steps: [{ label: 'Check the solar map', done: false }],
    } as const;
    const create = async () => {
      await enable();
      candidates = [
        { ...candidates[0], summary: 'Prepare the observatory briefing', urgent: false },
        { ...candidates[0], key: 'other', summary: 'Private unrelated appointment', urgent: false },
      ];
      await api.continuity.update(owner, { ...save, steps: [...save.steps], revision: 1 });
      await tick();
      const view = await read();
      const [situation] = view.situations;
      const suggested = situation.links.find((link) => link.relationship === 'suggested');
      assert.ok(suggested);
      assert.equal(situation.links.filter((link) => link.relationship === 'available').length, 1);
      const item = (await page()).items.find((i) => i.id === suggested.itemId)!;
      return { revision: view.revision, goalId: situation.id, itemId: item.id, itemRevision: item.revision };
    };

    const conversationTools = (isPrivate = () => true) => {
      type Args = ConstructorParameters<typeof InsightsTool>;
      return new InsightsTool(
        api,
        { privateChat: async (_owner, id) => id !== 'shared' && isPrivate() } as Args[1],
        {
          getConversationById: async (id) => ({
            id,
            title: 'Acceptance',
            userId: id === 'wrong' ? 'other' : owner,
            model: 'fixture',
            fresh: id === 'fresh',
            purpose: id === 'delegated' ? 'subagent' : 'chat',
          }),
        } as Args[2],
        {
          resolve: async (_owner, id) =>
            id === 'fresh-after-resolution'
              ? { ...PERSONAL_CONTEXT_SCOPE, fresh: true }
              : PERSONAL_CONTEXT_SCOPE,
          forProject: async () => PERSONAL_CONTEXT_SCOPE,
        },
      );
    };

    it('checks the actual tool boundary for private, Fresh, delegated and wrong-owner chats', async () => {
      const request = await create();
      const functions = conversationTools().getFunctions();
      const review = functions.find((f) => f.schema.name === 'review_situations');
      const follow = functions.find((f) => f.schema.name === 'track_situation_update');
      assert.ok(review && follow);
      assert.equal(follow.approval?.mode, 'always');
      assert.equal(follow.approval?.mandatory, true);
      const inquiry = { focus: 'waiting' };
      for (const id of ['shared', 'wrong', 'fresh', 'delegated', 'fresh-after-resolution']) {
        await assert.rejects(async () => review.handler(inquiry, owner, id), /unavailable/);
        await assert.rejects(async () => follow.handler(request, owner, id), /unavailable/);
      }
      const context = { userId: owner, contextScope: { ...PERSONAL_CONTEXT_SCOPE, fresh: true as const } };
      await assert.rejects(async () => follow.handler(request, owner, 'regular', context), /unavailable/);
      await assert.rejects(
        async () =>
          review.handler(inquiry, owner, 'regular', {
            userId: owner,
            subagentCoordination: true,
          }),
        /unavailable/,
      );
      assert.equal((await read()).revision, request.revision);
      const view = await review.handler(inquiry, owner, 'regular');
      assert.match(JSON.stringify(view), /Observatory briefing/);
      assert.doesNotMatch(JSON.stringify(view), /unrelated/);
    });

    const approved = (authorizeDispatch = async () => {}) => ({
      userId: owner,
      runId: 'run',
      conversation: { id: 'regular' },
      authorizeDispatch,
    });

    const newSituation = async () => {
      await enable();
      await tick();
      const [item] = (await page()).items;
      return {
        itemId: item.id,
        itemRevision: item.revision,
        revision: (await read()).revision,
        title: 'Weather report',
        step: 'Read the forecast',
      };
    };

    it('supplies the current revision for every review mode even with no goals', async () => {
      const input = await newSituation();
      const tool = conversationTools();
      for (const focus of ['learning', 'waiting', 'priorities', 'changes', 'quiet', 'blockers']) {
        const answer = await tool.handle('review_situations', { focus }, owner, 'regular');
        assert.equal(answer.revision, input.revision);
      }
    });

    it('reports a definite stale refusal without treating uncertain failures as safe to repeat', async () => {
      const input = await newSituation();
      const tool = conversationTools();
      const invoke = (request: typeof input, authorize?: () => Promise<void>) =>
        tool.handle('start_situation', request, owner, 'regular', approved(authorize));
      await assert.rejects(invoke({ ...input, revision: input.revision - 1 }), {
        code: 'insight_situation_not_applied',
        retryable: false,
        outcome: 'not_executed',
      });
      let dispatches = 0;
      const failure = new Error('unknown dispatch result');
      await assert.rejects(
        invoke(input, async () => {
          dispatches++;
          throw failure;
        }),
        (error) => error === failure,
      );
      assert.equal(dispatches, 1);
      assert.deepEqual((await read()).goals, []);
    });

    it('binds the update revision from list_insights even when the settings revision has not changed', async () => {
      const request = await create();
      const tools = conversationTools().getFunctions();
      const follow = tools.find((f) => f.schema.name === 'track_situation_update')!;
      const list = tools.find((f) => f.schema.name === 'list_insights')!;
      const link = (input: unknown) => follow.handler(input, owner, 'regular', approved());
      await assert.rejects(link({ ...request, itemRevision: undefined }));
      await assert.rejects(follow.handler(request, owner, 'regular'), /unavailable/);
      candidates[0].summary = 'A changed observatory briefing';
      await tick();
      const update = (await list.handler({}, owner, 'regular')).items.find(
        (i: { id: string }) => i.id === request.itemId,
      );
      assert.ok(update.revision > request.itemRevision);
      await assert.rejects(link(request), /changed/);
      assert.equal((await read()).revision, request.revision);
      const receipt = await link({ ...request, itemRevision: update.revision, relation: 'dependsOn' });
      const linked = (await read()).situations[0].links.find((entry) => entry.itemId === request.itemId);
      assert.equal(linked?.relation, 'dependsOn');
      assert.equal(receipt.goalId, request.goalId);
      assert.equal(receipt.linked, true);
    });

    it('starts one private manual goal and link in a single approved revision without changing permissions', async () => {
      const input = await newSituation();
      const before = await repo.account(owner);
      const tool = conversationTools();
      const createGoal = tool.getFunctions().find((f) => f.schema.name === 'start_situation')!;
      assert.equal(createGoal.approval?.mode, 'always');
      assert.equal(createGoal.approval?.mandatory, true);
      assert.equal(createGoal.approval?.preview, 'exact');
      const prepared = await tool.prepareArguments('start_situation', input, owner);
      assert.deepEqual(prepared, input);
      let grants = 0;
      const receipt = await createGoal.handler(
        prepared,
        owner,
        'regular',
        approved(async () => {
          grants++;
        }),
      );
      assert.equal(grants, 1);
      assert.equal(receipt.revision, input.revision + 1);
      const after = await repo.account(owner);
      assert.deepEqual(after.settings, { ...before.settings, revision: receipt.revision });
      const goals = after.continuity!.goals;
      assert.equal(goals.length, 1);
      assert.equal(goals[0].id, receipt.goalId);
      assert.equal(goals[0].title, input.title);
      assert.deepEqual(goals[0].steps, [{ label: input.step, done: false }]);
      assert.equal(goals[0].links?.length, 1);
      assert.equal((await read()).situations[0].links[0].relationship, 'confirmed');
      await assert.rejects(createGoal.handler(input, owner, 'regular', approved()), /changed/);
      assert.equal((await read()).goals.length, 1);
    });

    it('rejects injected trackers, delegated writes, invalid owners and revoked private access', async () => {
      const input = await newSituation();
      let available = true;
      const tool = conversationTools(() => available);
      const createGoal = tool.getFunctions().find((f) => f.schema.name === 'start_situation')!;
      for (const step of [
        'pr demo/framework#1',
        ' release demo/repo v1',
        'NPM pkg@1.0.0',
        'consumer demo/repo pkg@1.0.0',
      ]) {
        await assert.rejects(tool.prepareArguments('start_situation', { ...input, step }, owner));
        await assert.rejects(createGoal.handler({ ...input, step }, owner, 'regular', approved()));
      }
      await assert.rejects(
        createGoal.handler({ ...input, projectId: 'forged' }, owner, 'regular', approved()),
      );
      await assert.rejects(createGoal.handler(input, owner, 'regular', { ...approved(), userId: 'other' }));
      await assert.rejects(
        createGoal.handler(input, owner, 'regular', { ...approved(), subagentCoordination: true }),
      );
      await assert.rejects(createGoal.handler(input, owner, 'other-chat', approved()));
      const revoke = approved(async () => {
        available = false;
      });
      await assert.rejects(createGoal.handler(input, owner, 'regular', revoke), /unavailable/);
      const result = await read();
      assert.equal(result.revision, input.revision);
      assert.deepEqual(result.goals, []);
    });

    it('rejects private results when the chat becomes shared during list or review', async () => {
      await create();
      for (const name of ['list_insights', 'get_insight_briefing', 'review_situations']) {
        let calls = 0;
        const reader = conversationTools(() => ++calls === 1)
          .getFunctions()
          .find((f) => f.schema.name === name)!;
        await assert.rejects(reader.handler({ focus: 'waiting' }, owner, 'regular'), /unavailable/);
      }
    });

    it('rejects the entire start when feedback changes the selected item during dispatch', async () => {
      const input = await newSituation();
      const createGoal = conversationTools()
        .getFunctions()
        .find((f) => f.schema.name === 'start_situation')!;
      const race = approved(async () => {
        await api.feedback(owner, input.itemId, { action: 'read', revision: input.itemRevision });
      });
      await assert.rejects(createGoal.handler(input, owner, 'regular', race), {
        code: 'insight_situation_not_applied',
        outcome: 'not_executed',
        retryable: false,
      });
      const result = await read();
      assert.equal(result.revision, input.revision);
      assert.deepEqual(result.goals, []);
    });

    it('does not create a partial goal when the owner declines or the source disappears during approval', async () => {
      const input = await newSituation();
      const tool = conversationTools();
      const attempt = (authorize: () => Promise<void>) =>
        tool.handle('start_situation', input, owner, 'regular', approved(authorize));
      await assert.rejects(
        attempt(async () => {
          throw new Error('Declined');
        }),
        /Declined/,
      );
      await assert.rejects(
        attempt(async () => {
          sources.valid = async () => false;
        }),
        /unavailable/,
      );
      const account = await repo.account(owner);
      assert.equal(account.revision, input.revision);
      assert.deepEqual(account.continuity?.goals ?? [], []);
    });

    it('creates only one private goal for concurrent approvals of the same revision', async () => {
      const input = await newSituation();
      const tool = conversationTools();
      const attempt = () => tool.handle('start_situation', input, owner, 'regular', approved());
      const results = await Promise.allSettled([attempt(), attempt()]);
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      const current = await read();
      assert.equal(current.revision, input.revision + 1);
      assert.equal(current.goals.length, 1);
      assert.equal(current.situations[0].links.filter((link) => link.relationship === 'confirmed').length, 1);
    });

    it('requires explicit disambiguation when the same wording matches multiple goals', async () => {
      const request = await create();
      const other = await api.continuity.update(owner, {
        ...save,
        title: 'Prepare observatory',
        steps: [...save.steps],
        revision: request.revision,
      });
      const { itemId, goalId } = request;
      const second = other.goals.find((goal) => goal.id !== goalId)!;
      assert.ok(
        other.situations.every((entry) =>
          entry.links.some((link) => link.itemId === itemId && link.relationship === 'suggested'),
        ),
      );
      const waiting = () => briefing(api, owner, personal, { focus: 'waiting' });
      const before = await waiting();
      assert.equal(before.situations?.length, 2);
      assert.ok(before.situations?.every((entry) => entry.links.length === 0));
      await assert.rejects(track(api, owner, personal, { revision: other.revision, itemId }));
      await track(api, owner, personal, { ...request, revision: other.revision, goalId: second.id });
      const after = await waiting();
      assert.deepEqual(after.situations?.find((entry) => entry.id === goalId)?.links, []);
      assert.equal(after.situations?.find((entry) => entry.id === second.id)?.links[0].itemId, itemId);
    });

    it('suspends a typed relationship when evidence changes and requires a fresh review', async () => {
      const { revision, goalId, itemId, itemRevision } = await create();
      const action = {
        action: 'situation_link',
        id: goalId,
        itemId,
        itemRevision,
        decision: 'confirm',
        relation: 'blocks',
      } as const;
      const first = await api.continuity.update(owner, { ...action, revision });
      const update = (view: typeof first) => view.situations[0].links.find((l) => l.itemId === itemId)!;
      assert.equal(update(first).relation, 'blocks');
      assert.equal(update(first).relationship, 'confirmed');
      assert.equal(first.situations[0].linkReview.confirmed, 1);
      const saved = (await repo.account(owner)).continuity?.goals[0].links?.[0];
      assert.equal(saved?.relation, 'blocks');
      assert.ok(saved?.sourceDigest);
      assert.ok(!JSON.stringify(saved).includes(candidates[0].summary));

      candidates[0].summary = 'A changed observatory briefing';
      await tick();
      const changed = await read();
      assert.equal(update(changed).relationship, 'suggested');
      assert.equal(update(changed).needsReview, true);
      assert.equal(changed.situations[0].linkReview.needsReview, 1);
      assert.ok(!changed.goals[0].matches.includes(itemId));
      const speech = await briefing(api, owner, personal, { focus: 'blockers', goalId });
      assert.deepEqual(speech.situations?.[0].links, []);
      await assert.rejects(
        api.continuity.update(owner, { ...action, revision: changed.revision }),
        /changed/,
      );
      const reviewed = await api.continuity.update(owner, {
        ...action,
        revision: changed.revision,
        relation: 'fulfills',
        itemRevision: update(changed).itemRevision,
      });
      assert.equal(update(reviewed).relationship, 'confirmed');
      assert.equal(update(reviewed).relation, 'fulfills');
      assert.equal(reviewed.goals[0].state, 'active');
      assert.equal(reviewed.situations[0].linkReview.needsReview, 0);

      const [revoked] = candidates.splice(0, 1);
      const hidden = await read();
      assert.ok(!update(hidden));
      assert.equal(hidden.situations[0].linkReview.confirmed, 0);
      assert.ok(!JSON.stringify(hidden.situations).includes(revoked.summary));
    });

    it('never elevates a negated topic or silently re-links an excluded insight', async () => {
      const request = await create();
      const choice = { action: 'situation_link', id: request.goalId, itemId: request.itemId } as const;
      const excluded = await api.continuity.update(owner, {
        ...choice,
        decision: 'exclude',
        revision: request.revision,
      });
      const stale = { ...request, revision: excluded.revision };
      await assert.rejects(track(api, owner, personal, stale));
      candidates[0].summary = 'This is not the observatory briefing';
      await tick();
      const latest = await read();
      assert.equal(latest.revision, excluded.revision);
      const relationship = (view: typeof latest) =>
        view.situations[0].links.find((link) => link.itemId === request.itemId)?.relationship;
      assert.equal(relationship(latest), 'excluded');
      const restored = await api.continuity.update(owner, {
        ...choice,
        decision: 'restore',
        revision: latest.revision,
      });
      assert.equal(relationship(restored), 'available');
      assert.deepEqual(restored.goals[0].matches, []);
      await assert.rejects(
        api.continuity.update(owner, { ...choice, decision: 'restore', revision: restored.revision }),
      );
    });

    it('ignores paused goals in open questions, then removes all history when a goal is deleted', async () => {
      const request = await create();
      const receipt = await track(api, owner, personal, request);
      const paused = await api.continuity.update(owner, {
        ...save,
        id: request.goalId,
        revision: receipt.revision,
        state: 'paused',
        steps: [...save.steps],
      });
      const waiting = await briefing(api, owner, personal, { focus: 'waiting' });
      assert.deepEqual(waiting.situations, []);
      const focused = { focus: 'waiting', goalId: request.goalId };
      const context = await briefing(api, owner, personal, focused);
      assert.match(context.situations?.[0].summary ?? '', /paused/);
      await api.continuity.update(owner, {
        action: 'delete_goal',
        revision: paused.revision,
        id: request.goalId,
      });
      assert.deepEqual((await read()).situations, []);
      await assert.rejects(briefing(api, owner, personal, focused), /unavailable/);
    });

    it('keeps the same confirmed connection when a later goal revision changes the wording', async () => {
      const { revision, goalId, itemId } = await create();
      const linked = await api.continuity.update(owner, {
        revision,
        action: 'situation_link',
        id: goalId,
        itemId,
        decision: 'confirm',
      });
      const original = (await page()).items.find((item) => item.id === itemId)!;
      await api.feedback(owner, itemId, { action: 'read', revision: original.revision });
      await tick(2 * day);
      const service = new InsightService(repo, sources, config, () => now);
      const renamed = await service.continuity.update(owner, {
        ...save,
        id: goalId,
        revision: linked.revision,
        title: 'Spring launch',
        steps: [{ label: 'Review checklist', done: true }],
      });
      const [situation] = renamed.situations;
      assert.equal(situation.id, goalId);
      assert.equal(situation.title, 'Spring launch');
      assert.equal(situation.links.find((link) => link.itemId === itemId)?.relationship, 'confirmed');
      assert.ok(situation.history.some((e) => e.detail.includes('Reviewed')));
      assert.ok(situation.history.some((e) => e.detail.includes('updated')));
      assert.deepEqual((await read()).situations, renamed.situations);
      assert.equal((await repo.items(owner, personal)).find((row) => row.id === itemId)?.seen, true);
    });

    it('shows only verified or confirmed links in conversation and never acknowledges a visit by reading', async () => {
      const request = await create();
      const { goalId, itemId } = request;
      const before = await api.review.catchUp(owner, {});
      const ask = (focus: string) => briefing(api, owner, personal, { focus, goalId });
      const first = await ask('waiting');
      assert.ok(first.situations);
      assert.deepEqual(first.situations[0].links, []);
      assert.doesNotMatch(JSON.stringify(first), /unrelated|Prepare the/);
      const receipt = await track(api, owner, personal, request);
      assert.equal(receipt.linked, true);
      assert.equal(receipt.title, save.title);
      await assert.rejects(track(api, owner, personal, request), /changed/);
      const linked = await ask('changes');
      assert.ok('updates' in linked && linked.updates && linked.situations);
      assert.deepEqual(
        linked.situations[0].links.map((link) => link.itemId),
        [itemId],
      );
      assert.deepEqual(
        linked.updates.map((u) => u.id),
        [itemId],
      );
      assert.doesNotMatch(JSON.stringify(linked), /unrelated/);
      assert.ok('destinationWideReasons' in (await ask('quiet')));
      assert.ok('priorities' in (await briefing(api, owner, personal, { focus: 'priorities' })));
      assert.ok('suggestions' in (await briefing(api, owner, personal, { focus: 'learning' })));
      const latest = await api.review.catchUp(owner, {});
      assert.equal(latest.lastVisitAt, before.lastVisitAt);
      assert.deepEqual(latest.items.map((i) => i.id).sort(), before.items.map((i) => i.id).sort());
      assert.ok(latest.checkpoint);
      await api.review.acknowledge(owner, { checkpoint: latest.checkpoint });
      const unchanged = await ask('changes');
      assert.ok('updates' in unchanged && unchanged.updates && unchanged.situations);
      assert.deepEqual(unchanged.updates, []);
      assert.deepEqual(unchanged.situations, []);
    });

    it('does not keep private text or authorize a stale command after source revocation', async () => {
      const request = await create();
      const linked = await track(api, owner, personal, request);
      const stored = (await repo.account(owner)).continuity?.goals[0].links;
      assert.equal(stored?.length, 1);
      assert.doesNotMatch(JSON.stringify(stored), /Prepare the|unrelated|A reminder/);
      await api.save(owner, { revision: linked.revision, sources: ['learned'] });
      const current = await read();
      assert.deepEqual(current.situations[0].links, []);
      assert.doesNotMatch(JSON.stringify(current.situations), /Prepare the|unrelated|A reminder/);
      assert.equal((await repo.account(owner)).continuity?.goals[0].links?.length, 0);
      await assert.rejects(
        track(api, owner, personal, { ...request, revision: current.revision }),
        /no longer available/,
      );
      await api.save(owner, { revision: current.revision, sources: ['memory'] });
      candidates[0] = {
        ...candidates[0],
        evidence: candidates[0].evidence.map((e) => ({ ...e, observedAt: iso(now + 1) })),
      };
      await tick();
      const restored = await read();
      assert.equal(restored.situations[0].links[0]?.relationship, 'suggested');
    });

    it('rejects a duplicate or ambiguous command and separates same-name project and assistant goals', async () => {
      const project = { projectId: 'team', assistantId: null };
      const assistant = { projectId: 'team', assistantId: 'sky' };
      const grants = ['memory', 'project:team', 'assistant:sky'];
      sources.destinations = async () => [personal, project, assistant];
      sources.catalog = async () => grants.map((id) => ({ id, kind: id, label: id, description: '' }));
      const c = candidates[0];
      candidates = [personal, project, assistant].map((s, i) => ({
        ...c,
        ...s,
        title: 'Report ' + i,
        summary: 'Observatory briefing ' + i,
        urgent: false,
      }));
      await api.save(owner, { revision: 0, enabled: true, sources: grants });
      const ids: string[] = [];
      for (const scope of [{}, { projectId: 'team' }, assistant]) {
        const saved = await api.continuity.update(owner, {
          ...save,
          ...scope,
          revision: ids.length + 1,
          steps: [...save.steps],
        });
        ids.push(saved.goals[0].id);
      }
      await tick();
      const p = await api.continuity.read(owner, project);
      const link = p.situations[0].links[0];
      assert.equal(p.situations[0].links.length, 1);
      assert.match(link.title, /Report 1/);
      const item = (await api.list(owner, { projectId: project.projectId })).items.find(
        (i) => i.id === link.itemId,
      )!;
      const request = {
        revision: p.revision,
        goalId: ids[1],
        itemId: link.itemId,
        itemRevision: item.revision,
      };
      await assert.rejects(
        briefing(api, owner, assistant, { focus: 'waiting', goalId: ids[1] }),
        /unavailable/,
      );
      await assert.rejects(
        track(api, owner, assistant, { ...request, goalId: ids[2] }),
        /no longer available/,
      );
      await assert.rejects(track(api, owner, project, { ...request, goalId: ids[0] }), /no longer available/);
      await assert.rejects(track(api, owner, project, { revision: p.revision, itemId: link.itemId }));
      const results = await Promise.allSettled([
        track(api, owner, project, request),
        track(api, owner, project, request),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const answer = await briefing(api, owner, project, { focus: 'waiting' });
      assert.match(JSON.stringify(answer), /Report 1/);
      assert.doesNotMatch(JSON.stringify(answer), /Report [02]/);
      sources.valid = async () => false;
      await assert.rejects(briefing(api, owner, project, { focus: 'waiting' }), /unavailable/);
    });
  });

  describe('Verified goal notifications', () => {
    const source = 'github:selected';
    const label = 'pr demo/framework#2';
    const url = 'https://github.com/demo/framework/pull/2';
    const pkg = 'npm demo@1.4.0';

    beforeEach(async () => {
      config.interruptionCategories = ['dependency'];
      sources.catalog = async () =>
        [source, 'memory'].map((id) => ({ id, kind: id, label: id, description: id }));
      sources.checkSteps = async () =>
        new Map([
          [label, { source, url, done: true, detail: 'Merged' }],
          [pkg, { done: true, detail: 'Published' }],
        ]);
      await api.save(owner, {
        revision: 0,
        enabled: true,
        sources: ['memory', source],
        level: 'proactive',
        push: true,
        investigate: true,
      });
      await api.continuity.update(owner, {
        revision: 1,
        action: 'settings',
        smartCatchUp: true,
        backgroundInvestigations: true,
      });
      await api.continuity.update(owner, {
        revision: 2,
        action: 'save_goal',
        title: 'Ship release',
        state: 'active',
        steps: [label, pkg].map((step) => ({ label: step, done: false })),
      });
      candidates = Array.from({ length: 5 }, (_, index) => ({
        ...candidates[0],
        key: 'linked-' + index,
        title: 'Dependency ' + index,
        kind: 'dependency',
        urgent: false,
        evidence: [{ source, label, excerpt: 'Merged', observedAt: iso(now), url }],
      }));
    });

    it('uses a previously seen release to explain a new blocker without announcing that release twice', async () => {
      const pending = { ...candidates[0], title: 'Windows compatibility failure', summary: 'New blocker' };
      candidates = [];
      await tick();
      const [anchor] = (await page()).items;
      await api.feedback(owner, anchor.id, { action: 'read', revision: anchor.revision });
      const sent = (await repo.items(owner, personal)).find((r) => r.id === anchor.id)?.notified;
      assert.equal(sent, now);
      candidates = [pending];
      await tick(3 * 3600000);
      const latest = await api.continuity.read(owner, personal);
      const [board] = latest.situations;
      const [link] = board.links;
      assert.equal(link.relationship, 'verified');
      assert.match(board.summary, /possible blockers/);
      assert.deepEqual(
        latest.groups.map((g) => g.itemIds),
        [[link.itemId]],
      );
      assert.match(latest.groups[0].summary, /published on npm/);
      assert.equal((await repo.items(owner, personal)).find((r) => r.id === anchor.id)?.notified, sent);
      const question = await briefing(api, owner, personal, { focus: 'blockers', goalId: board.id });
      assert.ok(question.situations);
      assert.match(question.situations[0].findings ?? '', /Merged/);
      const cmd = { action: 'situation_link', id: board.id, itemId: link.itemId } as const;
      const excluded = await api.continuity.update(owner, {
        ...cmd,
        revision: latest.revision,
        decision: 'exclude',
      });
      assert.equal(excluded.situations[0].links[0].relationship, 'excluded');
      assert.doesNotMatch(excluded.situations[0].summary, /blocker/);
      assert.ok(excluded.groups.every((g) => g.title !== board.title));
      await tick(2 * 3600000);
      const persisted = await api.continuity.read(owner, personal);
      assert.equal(persisted.situations[0].links[0].relationship, 'excluded');
      const restored = await api.continuity.update(owner, {
        ...cmd,
        revision: persisted.revision,
        decision: 'restore',
      });
      assert.equal(restored.situations[0].links[0].relationship, 'verified');
      sources.checkSteps = async () => new Map();
      const outage = await api.continuity.read(owner, personal);
      assert.equal(outage.situations[0].links[0].relationship, 'available');
      assert.doesNotMatch(JSON.stringify(outage.situations), /Merged|Published/);
    });

    it('batches six verified routine updates once and withdraws stale and revoked release evidence', async () => {
      const targets: (string | null)[] = [];
      sources.notify = async (_, id, target) => {
        deliveries.push(id);
        targets.push(target);
      };
      await tick();
      const { groups } = await api.continuity.read(owner, personal);
      assert.equal(groups.length, 1);
      assert.equal(groups[0].itemIds.length, 6);
      assert.match(groups[0].summary, /demo@1.4.0 published on npm/);
      assert.deepEqual(targets, [null]);
      assert.equal((await repo.items(owner, personal)).filter((row) => row.notified === now).length, 6);
      await tick(3600000);
      assert.equal(deliveries.length, 1);
      sources.checkSteps = async () => new Map();
      const unavailable = await api.continuity.read(owner, personal);
      assert.equal(unavailable.groups[0].itemIds.length, 5);
      assert.doesNotMatch(unavailable.groups[0].summary, /published on npm/);
      await api.save(owner, { revision: unavailable.revision, sources: ['memory'] });
      assert.deepEqual((await api.continuity.read(owner, personal)).groups, []);
    });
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

  it('delivers the routine item selected by the configured model and charges one request', async () => {
    config.model = 'azure/team-deployment';
    await api.save(owner, {
      revision: 0,
      enabled: true,
      model: true,
      toast: true,
      sources: ['memory'],
      level: 'proactive',
    });
    candidates = [
      { ...candidates[0], urgent: false },
      { ...candidates[0], urgent: false, key: 'other', title: 'Other reminder', summary: 'Check schedule' },
    ];
    const calls: string[] = [];
    let selected: string | undefined;
    sources.rank = async (_, items, model) => {
      calls.push(model);
      selected = items[1].title;
      return [1, 0];
    };
    await tick();
    assert.deepEqual(calls, [config.model]);
    const notified = await db('insight_items').whereNotNull('notified').select('id');
    assert.equal(notified.length, 1);
    assert.equal((await api.get(owner, notified[0].id)).title, selected);
    assert.equal((await api.operations.diagnostics(owner)).modelRequests, 1);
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
