import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { DelegationService } from '../../application/DelegationService.js';
import type { Evidence } from '../../application/Ports.js';
import { verifyReport } from '../../application/Preparation.js';
import { evaluate } from '../../application/Reconcile.js';
import type { Assignment, Step } from '../../domain/Assignment.js';
import { calendarGate } from '../CalendarGate.js';
import { GaiaEvidence } from '../GaiaEvidence.js';
import type { Reminder } from '../Reminder.js';
import type { RepositoryAction } from '../RepositoryAction.js';
import { KnexStore } from '../persistence/KnexStore.js';
import { up as assignments } from '../persistence/db/knex/migrations/delegations/20261215000001_delegations.js';
import * as delivery from '../persistence/db/knex/migrations/delegations/20261215000006_delivery.js';
import { up as policy } from '../persistence/db/knex/migrations/delegations/20261215000003_policy.js';
import { up as allowance } from '../persistence/db/knex/migrations/delegations/20261215000004_allowance.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import type { WorkflowService } from '../../../workflows/application/WorkflowService.js';

const owner = 'd045460d-39b8-47c4-ab10-710eb16e1441';
const other = '86213462-5645-46c7-8231-5bf7bf6a4691';
const meetingId = 'fea464de-9967-43d5-b129-00aa2afe98a3';
const minute = 60_000;
const day = 1_440 * minute;
const epoch = Date.UTC(2027, 0, 1);
const days = (Date.UTC(2029, 0, 1) - epoch) / day;
const iso = (ms: number) => new Date(ms).toISOString();

// Independent fixture labels determine the expected outcome before any engine
// call. Do not derive a passing case from the response or the report checksum.
const faults = [
  'other owner',
  'stale admission',
  'failed run',
  'wrong run',
  'moved goal',
  'withdrawn publication',
  'missing evidence',
  'too early',
  'revoked access',
] as const;
type Fault = (typeof faults)[number];

function random(seed: number) {
  let state = seed;
  return (bound: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % bound;
  };
}

function picks(n: number, holdout: boolean, draw: (bound: number) => number) {
  if (n % 4 === 0) return new Set<Fault>();
  const issues = new Set<Fault>([faults[n % faults.length]]);
  // The second corpus combines failures never paired in the single-fault corpus.
  if (holdout) {
    issues.add(faults[(n + 1 + draw(faults.length - 1)) % faults.length]);
    if (draw(2)) issues.add(faults[draw(faults.length)]);
  }
  return issues;
}

function snapshot(id: string, now: number, issues: Set<Fault>): Assignment {
  const previous = iso(now - minute);
  const publication = (label: string): Step => ({
    label,
    kind: 'npm',
    status: 'verified',
    verifiedAt: previous,
    detail: 'Previously published',
  });
  const wake = issues.has('too early') ? now + 1 : now - 1;
  return {
    id,
    objective: 'Verify a release',
    permission: 'review',
    status: 'monitoring',
    createdAt: iso(now - day),
    updatedAt: previous,
    expiresAt: iso(now + day),
    goalId: 'release',
    goalDigest: 'original',
    revision: 7,
    failures: 0,
    events: [],
    requests: [],
    detail: 'Previously checked',
    steps: [
      {
        kind: 'workflow',
        label: 'workflow test',
        version: 3,
        status: 'verified',
        authorizedAt: previous,
        verifiedAt: previous,
        executionId: 'expected',
        detail: 'Tested',
      },
      publication('npm example@1.0.0'),
      publication('npm example-sdk@1.0.0'),
      { kind: 'wait', label: 'wait ' + iso(wake), status: 'pending', detail: 'Hold until release' },
    ],
  };
}

function fixture(id: string, issues: Set<Fault>, reverse: boolean) {
  const receipt = {
    account: issues.has('other owner') ? other : owner,
    version: issues.has('stale admission') ? 2 : 3,
    key: 'delegation-' + id + '-0',
    id: issues.has('wrong run') ? 'different' : 'expected',
  };
  const workflow = {
    async receipt(user: string, name: string, version: number, key: string) {
      if (receipt.account !== user || receipt.version !== version || name !== 'test' || key !== receipt.key)
        return;
      return { id: receipt.id };
    },
    async execution() {
      return { status: issues.has('failed run') ? 'failed' : 'completed' };
    },
  };
  const adapter = new GaiaEvidence(
    {} as InsightService,
    workflow as unknown as WorkflowService,
    {} as Knex,
    {} as Reminder,
    {} as RepositoryAction,
  );
  const reads: [string, { done: boolean; detail: string }][] = [
    ['npm example@1.0.0', { done: !issues.has('withdrawn publication'), detail: 'registry result' }],
    ['npm example-sdk@1.0.0', { done: true, detail: 'registry result' }],
    // A similarly named release is not evidence for the requested version.
    ['npm example@1.0.1', { done: true, detail: 'unrelated success' }],
  ];
  const ordered = [...reads];
  if (reverse) ordered.reverse();
  const proof: Evidence = {
    valid: async () => true,
    visible: async () => !issues.has('revoked access'),
    goal: async () => [],
    goalDigest: async () => (issues.has('moved goal') ? 'edited' : 'original'),
    observe: async () =>
      new Map(
        ordered.filter(([label]) => !issues.has('missing evidence') || label !== 'npm example-sdk@1.0.0'),
      ),
    inspect: adapter.inspect.bind(adapter),
    workflow: async () => assert.fail('Unexpected workflow lookup'),
    dispatch: async () => assert.fail('A readback cannot repeat an effect'),
    cancel: async () => assert.fail('A readback cannot cancel work'),
  };
  return proof;
}

describe('Independent delegation outcome qualification', () => {
  for (const [seed, holdout] of [
    [0x6ad07452, false],
    [0x392c6a53, true],
  ] as const) {
    const profile = holdout ? 'combined-fault holdout' : 'single-fault controls';
    it(
      'requires the same correct outcome under reversed evidence order for 731 days of ' + profile,
      async () => {
        const draw = random(seed);
        let accepted = 0;
        const covered = new Set<Fault>();
        for (let n = 0; n < days; n++) {
          const now = epoch + n * day + draw(day);
          const issues = picks(n, holdout, draw);
          issues.forEach((issue) => covered.add(issue));
          const id = seed + '-' + n;
          const context = id + ' ' + [...issues].join(', ');
          const expected = issues.size === 0;
          const stored = snapshot(id, now, issues);
          const reverse = structuredClone(stored);
          await evaluate(owner, stored, fixture(id, issues, false), now);
          await evaluate(owner, reverse, fixture(id, issues, true), now);
          assert.equal(stored.status === 'completed', expected, context);
          assert.equal(stored.result !== undefined, expected, context);
          assert.deepEqual(stored, reverse, context);
          if (expected) {
            accepted++;
            assert.ok(verifyReport(stored, stored.result!), context);
            assert.equal(verifyReport(stored, stored.result! + '\nAdditional success'), false, context);
          }
        }
        assert.equal(days, 731);
        assert.equal(accepted, 183);
        assert.equal(covered.size, faults.length);
      },
    );
  }

  it('rejects stale, moved and withdrawn calendar evidence on each day including leap day', async () => {
    const draw = random(0x6ef31ce3);
    for (let n = 0; n < days; n++) {
      const now = epoch + n * day + draw(day);
      const appointment = iso(now + 30 * minute);
      const label = 'appointment ' + meetingId + ' 8 ' + appointment;
      const current = {
        id: meetingId,
        kind: 'meeting',
        classification: 'verified',
        state: 'active',
        revision: 8,
        projectId: null,
        assistantId: null,
        expiresAt: appointment,
        verifiedAt: iso(now - draw(minute)),
        evidence: [{ source: 'calendar:sample' }],
      };
      const cases = [
        current,
        { ...current, verifiedAt: iso(now - minute - 1) },
        { ...current, revision: 9 },
        { ...current, expiresAt: iso(now + 31 * minute) },
        { ...current, state: 'dismissed' },
      ];
      for (const [index, value] of cases.entries()) {
        const result = await calendarGate({ get: async () => value }, owner, {}, label, now);
        assert.equal(result?.done === true, index === 0, 'calendar day ' + n + ' variant ' + index);
      }
    }
  });

  it('recovers from late acknowledgments and conflicting observations without trusting an old success', async () => {
    const draw = random(0x7b16b620);
    const cases = ['late', 'duplicate', 'different receipt', 'unavailable', 'old successful run'] as const;
    for (let month = 0; month < 24; month++) {
      const now = Date.UTC(2027, month, 1);
      const job = snapshot('recovery-' + month, now, new Set());
      const step = job.steps[0];
      step.status = 'running';
      delete step.verifiedAt;
      delete step.executionId;
      job.status = 'uncertain';
      const responses = [...cases];
      for (let i = responses.length - 1; i > 0; i--) {
        const j = draw(i + 1);
        [responses[i], responses[j]] = [responses[j], responses[i]];
      }
      const gate = fixture(job.id, new Set(), !!draw(2));
      gate.receipt = async () => 'expected';
      for (const [i, response] of responses.entries()) {
        const issues = new Set<Fault>();
        if (response === 'old successful run') issues.add('stale admission');
        if (response === 'different receipt') issues.add('wrong run');
        if (response === 'unavailable') issues.add('other owner');
        const authority = fixture(job.id, issues, !!draw(2));
        const delayed = response === 'late' || response === 'duplicate';
        authority.receipt = async () => (delayed ? undefined : 'expected');
        if (delayed) authority.inspect = async () => 'running';
        await evaluate(owner, job, authority, now + i * minute);
        assert.ok(['running', 'uncertain'].includes(job.status), response);
        assert.equal(job.result, undefined, response);
      }
      await evaluate(owner, job, gate, now + cases.length * minute);
      assert.equal(job.status, 'completed');
      assert.equal(step.executionId, 'expected');
      assert.ok(verifyReport(job, job.result!));
    }
  });

  it('isolates owners and distinguishes missed wakeups from expired grants over 24 worker restarts on SQLite', async () => {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    try {
      await db.schema.createTable('users', (table) => table.string('id').primary());
      await db('users').insert([{ id: owner }, { id: other }]);
      await assignments(db);
      await policy(db);
      await allowance(db);
      await delivery.up(db);
      let now = epoch;
      const service = () =>
        new DelegationService(
          new KnexStore(db),
          fixture('unused', new Set(), false),
          { mode: 'prepare', enabled: true, context: false, maxSteps: 2 },
          () => now,
        );
      for (let month = 0; month < 24; month++) {
        now = Date.UTC(2027, month, 9, 23, 59);
        const expiry = now + 45 * minute;
        const initial = service();
        const proposal = await initial.propose(owner, {
          objective: 'Wait for the review window',
          permission: 'prepare',
          expiresAt: iso(expiry),
          steps: ['wait ' + iso(now + 2 * minute)],
        });
        const command = { command: 'start', revision: 1, requestId: meetingId };
        await assert.rejects(initial.change(other, proposal.id, command), /unavailable/);
        const started = await initial.change(owner, proposal.id, command);
        assert.equal(started.status, 'monitoring');
        const late = month % 2 === 1;
        now = late ? expiry : expiry - 1;
        const restarted = service();
        await Promise.all([restarted.sweep(), service().sweep()]);
        const result = await restarted.get(owner, proposal.id);
        assert.equal(result.status, late ? 'expired' : 'completed');
        assert.equal(result.revision, started.revision + 1);
        assert.equal(!!result.result, !late);
        await assert.rejects(restarted.get(other, proposal.id), /unavailable/);
      }
    } finally {
      await db.destroy();
    }
  });
});
