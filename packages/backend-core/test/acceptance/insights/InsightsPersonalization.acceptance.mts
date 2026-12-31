import { defaultPolicy } from '../../../src/modules/proactive-intelligence/domain/reliability/Policy.js';
// node --import tsx packages/backend-core/test/acceptance/insights/InsightsPersonalization.acceptance.mts
// Synthetic paired replay, not a measurement of real-world user satisfaction. No network, model,
// provider accounts or push. Each profile gets the same events, order, true utility and busy periods
// in six independent histories. Feedback depends on what that history actually delivered.
import assert from 'node:assert/strict';
import knex from 'knex';
import type { FeedbackContext } from '../../../src/modules/proactive-intelligence/application/FeedbackReflection.js';
import { InsightWorker } from '../../../src/modules/proactive-intelligence/application/InsightWorker.js';
import { hash, respond } from '../../../src/modules/proactive-intelligence/application/Selection.js';
import type { Sources } from '../../../src/modules/proactive-intelligence/application/Ports.js';
import { contextualize } from '../../../src/modules/proactive-intelligence/domain/ContextualEvidence.js';
import {
  day,
  defaults,
  iso,
  personal,
  type Candidate,
} from '../../../src/modules/proactive-intelligence/domain/Insight.js';
import type { Statement } from '../../../src/modules/proactive-intelligence/domain/MemoryRules.js';
import { KnexInsightRepository } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/KnexInsightRepository.js';
import { up as insights } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import { up as operations } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';
import { up as reviews } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import { up as continuity } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import { up as alerts } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
import { emptyContinuity } from '../../../src/modules/proactive-intelligence/domain/continuity/Continuity.js';

const start = Date.parse('2027-01-01T14:00:00Z');
const days = 180;
const hour = 3_600_000;
const profiles = ['meetings', 'failures', 'switches', 'deadlines'] as const;
const modes = ['fixed', 'feedback', 'persistent', 'outcomes', 'stated', 'noHold'] as const;
type Profile = (typeof profiles)[number];
type Mode = (typeof modes)[number];
type Kind = 'meeting' | 'failure' | 'commitment';
interface Outcome {
  useful: boolean;
  sent: boolean;
  urgent: boolean;
  busy: boolean;
}
interface History {
  profile: Profile;
  mode: Mode;
  userId: string;
  outcomes: Outcome[];
}

const histories: History[] = profiles.flatMap((profile) =>
  modes.map((mode) => ({
    profile,
    mode,
    userId: profile + '-' + mode,
    outcomes: [],
  })),
);
const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
const repo = new KnexInsightRepository(db);
const clock = () => start + tick * day;
const busy = () => tick % 11 === 2;
const urgent = () => tick % 17 === 4;
const sent = new Map<string, string>();
let tick = 0;

function desired(profile: Profile, index: number): Kind {
  if (profile === 'meetings') return 'meeting';
  if (profile === 'failures') return 'failure';
  if (index >= 60 && index < 120) return 'failure';
  return profile === 'switches' ? 'meeting' : 'commitment';
}

function preference(profile: Profile, mode: Mode): Statement[] {
  if (mode === 'outcomes' || mode === 'feedback' || mode === 'persistent' || mode === 'fixed') return [];
  const quotes = {
    meeting: 'I prefer meeting preparation.',
    failure: 'I prioritize failed tasks.',
    commitment: 'I prioritize deadlines.',
  };
  const changed = profile === 'switches' || profile === 'deadlines';
  // A new statement replaces the old one three days after the hidden preference changes.
  const observedDay = !changed || tick < 63 ? 0 : tick < 123 ? 63 : 123;
  return [
    {
      id: 'priority-' + observedDay,
      basis: 'preference',
      observed: start + observedDay * day - hour,
      quote: quotes[desired(profile, observedDay)],
    },
  ];
}

function event(kind: Kind, index: number, immediate: boolean): Candidate {
  const key = [index, kind, immediate ? 'urgent' : 'regular'].join('-');
  const observed = start + index * day - 1000;
  const source = { meeting: 'calendar:selected', failure: 'activity', commitment: 'memory' };
  // Match the distinct lifetimes of an upcoming meeting, a failed task, and an undated promise.
  const life = { meeting: 4 * hour, failure: 7 * day, commitment: 14 * day };
  return {
    ...personal,
    key,
    kind,
    title: key,
    summary: key,
    why: 'Synthetic event',
    actions: [],
    urgent: immediate,
    classification: kind === 'commitment' ? 'supported' : 'verified',
    verifiedAt: iso(clock()),
    expiresAt: iso(observed + (immediate ? hour / 3 : life[kind])),
    evidence: [{ source: source[kind], observedAt: iso(observed), label: 'Status', excerpt: key }],
  };
}

function current(history: History): Candidate[] {
  const all: Candidate[] = [];
  const alternative = history.profile === 'deadlines' ? 'commitment' : 'meeting';
  for (let index = Math.max(0, tick - 13); index <= tick; index++) {
    all.push(event('failure', index, false), event(alternative, index, false));
  }
  if (urgent()) all.push(event('commitment', tick, true));
  const records = preference(history.profile, history.mode);
  return all
    .filter((item) => Date.parse(item.expiresAt) > clock())
    .map((item) => contextualize(records, item, history.mode !== 'fixed'));
}

// Alternate a one-second recency lead. Do not let random UUID tie-breaking vary between histories.
const synchronize = repo.sync.bind(repo);
repo.sync = async (...args) => {
  const [, , rows, , , candidates] = args;
  for (const row of rows) {
    const kind = candidates?.get(row.digest)?.kind;
    if ((kind === 'failure') === (tick % 2 === 0)) row.createdAt -= 1000;
  }
  return synchronize(...args);
};

const sources: Sources = {
  catalog: () => Promise.resolve([]),
  valid: () => Promise.resolve(true),
  destinations: () => Promise.resolve([personal]),
  collect: async (owner) => current(histories.find((h) => h.userId === owner.userId)!),
  busy: () => Promise.resolve(busy()),
  voiceAllowed: () => Promise.resolve(false),
  channels: () => Promise.resolve({ toast: true, push: false }),
  notify: async (userId, _id, itemId) => {
    assert(itemId && !sent.has(userId));
    sent.set(userId, itemId);
  },
  rank: async () => assert.fail('No model ranking'),
  investigate: async () => assert.fail('No investigation'),
};

async function initialize() {
  await db.schema.createTable('users', (table) => table.string('id').primary());
  for (const migrate of [insights, operations, reviews, continuity, alerts]) await migrate(db);
  await db('users').insert(histories.map(({ userId }) => ({ id: userId })));
  for (const { userId, mode } of histories) {
    const settings = {
      ...defaults(),
      revision: 1,
      enabled: true,
      toast: true,
      level: 'proactive' as const,
      dailyLimit: 1,
      sources: ['activity', 'calendar:selected', 'learned', 'memory'],
      ...(mode === 'outcomes' && { reliability: { ...defaultPolicy(), learnOutcomes: true } }),
      respectAvailability: mode !== 'noHold',
      personalize: mode !== 'fixed',
    };
    assert(await repo.save(await repo.account(userId), settings, start - day));
    if (mode === 'persistent') {
      const account = await repo.account(userId);
      const changes = { next: { ...emptyContinuity(), rememberFeedback: true } };
      assert(await repo.save(account, { ...settings, revision: 2 }, start - day, undefined, changes));
    }
  }
}

async function review(history: History) {
  const { userId, mode, profile } = history;
  const choice = sent.get(userId);
  assert.equal(!!choice, mode === 'noHold' || !busy(), 'Unexpected suppression or delivery');
  const fresh = (await repo.items(userId, personal)).filter((row) => row.createdAt >= clock() - 1000);
  assert.equal(fresh.length, urgent() ? 3 : 2);
  const pool = new Map(current(history).map((candidate) => [hash(candidate), candidate]));
  let useful = false;
  const target = desired(profile, tick);
  for (const row of fresh) {
    const item = pool.get(row.digest)!;
    const selected = row.id === choice;
    assert.equal(!!row.notified, selected);
    if (selected) {
      if (urgent()) assert(item.urgent, 'A regular update displaced an urgent commitment');
      useful = item.urgent || item.kind === target;
    }
    // A daily inbox reader sees the rest. For two out of three dates they explicitly flag an
    // unwanted interruption. Only an explicit learning opt-in outlives an expired item.
    const action = selected && !useful && tick % 3 !== 1 ? 'fewer' : 'read';
    const next = respond(row, { action, revision: row.revision }, clock() + 60_000);
    const context: FeedbackContext | undefined =
      mode === 'persistent' || mode === 'outcomes'
        ? { account: await repo.account(userId), candidate: item, action }
        : undefined;
    assert(await repo.feedback(next, row.revision, context));
  }
  history.outcomes.push({ useful, sent: !!choice, busy: busy(), urgent: urgent() });
}

function report(profile: Profile) {
  const outcomes = (mode: Mode) => histories.find((h) => h.profile === profile && h.mode === mode)!.outcomes;
  const baseline = outcomes('fixed');
  const scores = (['fixed', 'feedback', 'persistent', 'outcomes', 'stated'] as const).map((mode) => {
    const results = outcomes(mode);
    const afterChange = results.filter((r, i) => i >= 60 && i % 60 < 7 && r.sent && !r.urgent);
    const correct = results.filter((r) => r.useful).length;
    const delivered = results.filter((r) => r.sent).length;
    const replacements = results.filter((r, i) => !r.useful && baseline[i].useful).length;
    const rescues = results.filter((r, i) => r.useful && !baseline[i].useful).length;
    assert.equal(correct - baseline.filter((r) => r.useful).length, rescues - replacements);
    assert.equal(results.length, days);
    return {
      mode,
      delivered,
      useful: correct,
      unwanted: delivered - correct,
      rescues,
      usefulDisplaced: replacements,
      weeklyAfterSwitch: ['switches', 'deadlines'].includes(profile)
        ? [afterChange.filter((r) => r.useful).length, afterChange.length]
        : null,
      usefulPer60Days: [0, 60, 120].map((d) => results.slice(d, d + 60).filter((r) => r.useful).length),
    };
  });
  const persistent = scores.find((s) => s.mode === 'persistent')!;
  for (const baseline of scores.filter((s) => s.mode === 'fixed' || s.mode === 'feedback')) {
    assert.equal(persistent.delivered, baseline.delivered);
    assert(persistent.useful >= baseline.useful, profile + ': feedback ranking regressed');
  }
  const suppressed = outcomes('noHold').filter((r) => r.busy);
  const prevented = suppressed.filter((r) => !r.useful).length;
  const usefulHeld = suppressed.length - prevented;
  const urgentHeld = suppressed.filter((r) => r.urgent).length;
  // On days with no hold, different earlier feedback may also change later choices.
  const subsequentDelta =
    outcomes('stated').filter((r) => r.useful).length -
    outcomes('noHold').filter((r) => !r.busy && r.useful).length;
  console.log(JSON.stringify({ profile, scores, prevented, usefulHeld, urgentHeld, subsequentDelta }));
}

try {
  await initialize();
  const worker = new InsightWorker(
    repo,
    sources,
    {
      enabled: true,
      shadow: false,
      actionsEnabled: false,
      model: '',
      dailyModelLimit: 0,
      dailyNotificationLimit: 1,
      reconcileIntervalMs: day,
      personalizationEnabled: true,
      interruptionCategories: ['meeting', 'failure', 'commitment'],
    },
    clock,
  );
  for (tick = 0; tick < days; tick++) {
    sent.clear();
    await worker.sweep();
    assert.equal((await repo.due(clock())).length, 0);
    for (const history of histories) await review(history);
  }
  assert.equal((await db('insight_accounts').where({ failed: true })).length, 0);
  for (const profile of profiles) report(profile);
  for (const [mode, target] of [
    ['outcomes', 0.9],
    ['stated', 0.98],
  ] as const) {
    const sent = histories
      .filter((h) => h.mode === mode)
      .flatMap((h) => h.outcomes)
      .filter((x) => x.sent);
    const useful = sent.filter((x) => x.useful).length;
    console.log(mode, useful, sent.length);
    assert(useful >= target * sent.length, mode + ' missed its usefulness gate');
  }
} finally {
  await db.destroy();
}
