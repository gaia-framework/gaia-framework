import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { minute, owner, replay, west, type Engine } from '../../acceptance/insights/replay/Engine.js';
import { InsightWorker } from '../../../src/modules/proactive-intelligence/application/InsightWorker.js';
import { InsightService } from '../../../src/modules/proactive-intelligence/application/InsightService.js';
import type { Sources } from '../../../src/modules/proactive-intelligence/application/Ports.js';
import { reference, type Match } from '../../../src/modules/proactive-intelligence/application/Selection.js';
import { catchUpGroups } from '../../../src/modules/proactive-intelligence/application/continuity/Briefing.js';
import {
  changeLink,
  situationBoard,
} from '../../../src/modules/proactive-intelligence/application/continuity/SituationBoard.js';
import {
  resolveSituations,
  situationBatch,
} from '../../../src/modules/proactive-intelligence/application/continuity/Situations.js';
import {
  emptyContinuity,
  type Goal,
} from '../../../src/modules/proactive-intelligence/domain/continuity/Continuity.js';
import {
  categories,
  personal,
  type Candidate,
} from '../../../src/modules/proactive-intelligence/domain/Insight.js';

async function fixture(engine: Engine) {
  const account = await engine.store.account(owner);
  const goal: Goal = {
    ...personal,
    id: randomUUID(),
    title: 'Prepare catalog',
    state: 'active',
    changedAt: engine.now,
    steps: [{ label: 'Check approval', done: false }],
  };
  const entry = (candidate: Candidate): Match => ({
    row: reference(account, candidate, engine.now),
    candidate,
  });
  const anchor = engine.event('dependency', 'Release milestone', personal, 'github:team');
  anchor.key = 'goal:' + goal.id;
  anchor.evidence[0].url = 'https://github.com/demo/catalog/pull/72';
  const update = engine.event('dependency', 'Review pending', personal, 'github:team');
  const follow = engine.event('commitment', 'Ask again tomorrow', personal, 'learned');
  const message = { ...follow.evidence[0], conversationId: 'release', messageId: 'owner-1' };
  follow.evidence = [message];
  update.evidence = [...anchor.evidence, message];
  const next = {
    ...emptyContinuity(),
    goals: [goal],
    backgroundInvestigations: true,
    smartCatchUp: true,
  };
  const settings = { ...account.settings, investigate: true, revision: account.revision + 1 };
  assert(await engine.store.save(account, settings, engine.now, undefined, { next }));
  return { goal, entry, anchor: entry(anchor), update: entry(update), follow: entry(follow), next };
}

function sourceFixture(engine: Engine, notices: (string | null)[]): Sources {
  return {
    valid: async () => true,
    destinations: async () => [personal],
    catalog: async () => [],
    collect: async () => engine.records,
    channels: async () => ({ toast: true, push: false }),
    busy: async () => false,
    voiceAllowed: async () => false,
    notify: async (_, _id, item) => {
      notices.push(item);
    },
    rank: async () => assert.fail('Unexpected ranking call'),
    investigate: async () => assert.fail('Unexpected investigation'),
  };
}

function worker(engine: Engine, notices: (string | null)[]) {
  return new InsightWorker(
    engine.store,
    sourceFixture(engine, notices),
    {
      enabled: true,
      shadow: false,
      actionsEnabled: false,
      model: '',
      dailyModelLimit: 0,
      dailyNotificationLimit: 3,
      interruptionCategories: categories,
      reconcileIntervalMs: minute,
    },
    () => engine.now,
  );
}

describe('Situation relationships across the board, delivery, history and catch-up', () => {
  it('stops automatic PR links after opt-out while retaining and accepting manual links', () =>
    replay({ preferences: { voice: true } }, async (engine) => {
      const { goal, update, follow } = await fixture(engine);
      update.candidate.originatingCommitment = follow.candidate.key;
      update.candidate.urgent = true;
      engine.records = [update.candidate, follow.candidate];
      const delivery = worker(engine, []);
      delivery.config.deliveryEnabled = false;
      await delivery.sweep();
      const [pr, commitment] = await engine.inbox();
      assert.equal(pr.title, update.candidate.title);
      const confirm = (itemId: string, revision: number) =>
        engine.api.continuity.update(owner, {
          action: 'situation_link',
          id: goal.id,
          itemId,
          revision,
          decision: 'confirm',
        });
      const initial = await confirm(commitment.id, 2);
      const relation = (page: typeof initial, id: string) =>
        page.situations[0].links.find((link) => link.itemId === id)?.relationship;
      assert.equal(relation(initial, pr.id), 'verified');
      const off = await engine.api.continuity.update(owner, {
        action: 'settings',
        revision: initial.revision,
        backgroundInvestigations: false,
        spokenBriefings: true,
      });
      assert.equal(relation(off, commitment.id), 'confirmed');
      assert.equal(relation(off, pr.id), 'available');
      assert.deepEqual(off.goals[0].matches, [commitment.id]);
      engine.now += minute;
      await delivery.sweep();
      const history = (await engine.store.account(owner)).continuity?.goals[0].observations;
      assert.deepEqual(history?.map((e) => e.fingerprint), [follow.row.fingerprint]);

      const sources = sourceFixture(engine, []);
      sources.voiceAllowed = async () => true;
      const config = { ...delivery.config, deliveryEnabled: true };
      const api = new InsightService(engine.store, sources, config, () => engine.now);
      const call = { sessionId: 'active', conversationId: 'regular' };
      const offer = await api.voice(owner, { ...call, briefing: true });
      assert('offerId' in offer && typeof offer.offerId === 'string');
      const reply = await api.voice(owner, { ...call, offerId: offer.offerId, answer: 'accept' });
      assert('briefing' in reply && typeof reply.briefing === 'string');
      assert.match(reply.briefing, /Review pending.*For Prepare catalog\. Ask again tomorrow/);
      const manual = await confirm(pr.id, off.revision);
      assert.equal(relation(manual, pr.id), 'confirmed');
    }));

  it('renews reverified milestones across days without changing review state or replaying alerts', () =>
    replay({}, async (engine) => {
      const { anchor } = await fixture(engine);
      const day = 1440 * minute;
      const initial = engine.now;
      const checked = (at: number) => ({
        ...anchor.candidate,
        verifiedAt: new Date(at).toISOString(),
        expiresAt: new Date(at + day).toISOString(),
      });
      engine.records = [checked(initial)];
      await engine.scan();
      const [first] = await engine.inbox();
      await engine.api.feedback(owner, first.id, { action: 'read', revision: first.revision });
      const before = (await engine.api.continuity.read(owner, personal)).situations[0].history;
      for (const days of [0.75, 1.1, 3, 14]) {
        const now = initial + days * day;
        engine.records = [checked(now)];
        await engine.store.cleanup(now);
        assert.deepEqual(await engine.scan(now), []);
        const [current] = await engine.inbox();
        assert.equal(current?.id, first.id);
        assert(current.read);
        assert.equal(current.revision, first.revision + 1);
        assert.deepEqual((await engine.api.continuity.read(owner, personal)).situations[0].history, before);
      }
      engine.records = [];
      await engine.scan(engine.now + minute);
      assert.deepEqual(await engine.inbox(), []);
    }));

  it('uses a read milestone for context without notifying it or unrelated updates again', () =>
    replay({}, async (engine) => {
      const { goal, anchor, update, follow } = await fixture(engine);
      engine.records = [anchor.candidate];
      const notices: (string | null)[] = [];
      const delivery = worker(engine, notices);
      delivery.config.deliveryEnabled = false;
      await delivery.sweep();
      const [read] = await engine.inbox();
      await engine.api.feedback(owner, read.id, { action: 'read', revision: read.revision });

      engine.now += minute;
      engine.records.push(update.candidate, follow.candidate);
      const unrelated = engine.event('failure', 'Unrelated update');
      unrelated.classification = 'supported';
      engine.records.push(unrelated);
      delivery.config.deliveryEnabled = true;
      await delivery.sweep();
      assert.deepEqual(notices, [null], 'One grouped notice is expected');
      const page = await engine.api.continuity.read(owner, personal);
      const verified = page.situations[0].links.filter((link) => link.relationship === 'verified');
      assert.equal(verified.length, 2);
      const group = page.groups.find((g) => g.title === goal.title);
      const linked = new Set(verified.map((link) => link.itemId));
      assert.deepEqual(new Set(group?.itemIds), linked);
      const rows = await engine.store.items(owner, personal);
      assert.equal(rows.length, 4);
      for (const row of rows) assert.equal(row.notified !== null, linked.has(row.id));
      const saved = await engine.store.account(owner);
      const history = saved.continuity?.goals[0].observations ?? [];
      assert.deepEqual(
        new Set(history.map((v) => v.fingerprint)),
        new Set([anchor, update, follow].map((v) => v.row.fingerprint)),
      );
    }));

  it('does not learn situation history under deployment shadow or alter the owner setting', () =>
    replay({}, async (engine) => {
      const { anchor, update } = await fixture(engine);
      engine.records = [anchor.candidate, update.candidate];
      const notices: (string | null)[] = [];
      const delivery = worker(engine, notices);
      delivery.config.shadow = true;
      await delivery.sweep();
      assert.equal((await engine.store.items(owner, personal)).length, 2);
      assert.deepEqual(notices, []);
      const saved = await engine.store.account(owner);
      assert.equal(saved.settings.shadow, false);
      assert.equal(saved.continuity?.goals[0].observations?.length ?? 0, 0);
      delivery.config.shadow = false;
      engine.now += minute;
      await delivery.sweep();
      const active = await engine.store.account(owner);
      assert.equal(active.continuity?.goals[0].observations?.length, 2);
    }));

  it('requires an exact message bridge within one owner and destination', () =>
    replay({}, async (engine) => {
      const { goal, anchor, follow, update, entry } = await fixture(engine);
      const base = follow.candidate.evidence[0];
      const url = 'https://example.com/notes/42';
      update.candidate.evidence.push({ ...base, url, conversationId: undefined, messageId: undefined });
      const alternatives = [
        { ...base, messageId: 'another' },
        { ...base, conversationId: 'other' },
        { ...base, source: 'memory' },
        { ...base, url, messageId: undefined, conversationId: undefined },
      ].map((e, i) => entry({ ...follow.candidate, evidence: [e], key: 'candidate-' + i }));
      const foreign = entry({ ...follow.candidate, ...west });
      const otherOwner = entry(follow.candidate);
      otherOwner.row.userId = 'other';
      const items = [anchor, update, follow, ...alternatives, foreign, otherOwner];
      const resolved = resolveSituations(items, [goal], true);
      assert.deepEqual([...resolved.keys()], [anchor, update, follow]);
      const decision = {
        action: 'situation_link' as const,
        decision: 'exclude' as const,
        id: goal.id,
        itemId: follow.row.id,
        revision: 2,
      };
      const { next } = changeLink(
        { ...emptyContinuity(), goals: [goal] },
        personal,
        decision,
        items,
        engine.now,
        true,
      );
      assert(!resolveSituations(items, next.goals, true).has(follow));
      assert.deepEqual(situationBatch(update, [follow], next.goals, [anchor]), [update]);
    }));

  it('never chooses the first of ambiguous goals and respects owner confirmation without an anchor', () =>
    replay({}, async (engine) => {
      const { goal, entry, anchor, update, follow, next } = await fixture(engine);
      const second = { ...goal, id: randomUUID(), title: 'Other release' };
      const other = entry({ ...anchor.candidate, key: 'goal:' + second.id });
      const items = [anchor, other, update, follow];
      const goals = [goal, second];
      for (const order of [goals, [...goals].reverse()]) {
        const resolved = resolveSituations(items, order, true);
        assert(!resolved.has(update));
        assert(!resolved.has(follow));
        const board = situationBoard(goal, items, new Map(), true, resolved);
        assert(board.links.every((link) => link.relationship !== 'verified'));
      }
      const confirm = (id: string) => ({
        action: 'situation_link' as const,
        decision: 'confirm' as const,
        id,
        itemId: update.row.id,
        revision: 2,
      });
      const confirmed = changeLink(
        { ...next, goals },
        personal,
        confirm(goal.id),
        items,
        engine.now,
        true,
      ).next;
      assert.equal(resolveSituations([update], confirmed.goals, true).get(update)?.id, goal.id);
      assert.equal(resolveSituations(items, confirmed.goals, true).get(follow)?.id, goal.id);
      const duplicate = changeLink(confirmed, personal, confirm(second.id), items, engine.now, true).next;
      assert(!resolveSituations(items, duplicate.goals, true).has(update));
      const groups = catchUpGroups(items, duplicate.goals, new Map());
      assert(
        groups
          .filter((g) => goals.some((goal) => goal.title === g.title))
          .every((g) => g.itemIds.length === 1),
      );
    }));
});
