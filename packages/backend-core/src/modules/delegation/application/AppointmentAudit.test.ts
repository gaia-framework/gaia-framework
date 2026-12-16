import assert from 'node:assert/strict';
import { AppError } from '../../../shared/types/errorTypes.js';
import type { Assignment, Step } from '../domain/Assignment.js';
import { inspectAppointment, nextAppointmentAudit } from './AppointmentAudit.js';
import type { Evidence } from './Ports.js';

const then = '2027-11-07T04:00:00Z';
const now = Date.parse(then);
const start = '2027-11-07T01:30:00-05:00';
const gate = 'appointment d56ed98e-deaf-4ee9-8551-2dc203dc3d52 3 ' + start;

function plan(): Assignment {
  return {
    id: 'plan',
    permission: 'selected',
    objective: 'Private appointment',
    status: 'completed',
    steps: [
      { kind: 'appointment', label: gate, status: 'verified', detail: 'Private title' },
      {
        kind: 'remind',
        label: 'remind 2027-11-07T06:15:00Z Private reminder',
        status: 'verified',
        executionId: 'scheduler-task',
        authorizedAt: then,
        detail: '',
      },
    ],
    revision: 8,
    createdAt: then,
    updatedAt: then,
    expiresAt: '2027-11-08T00:00:00Z',
    detail: '',
    events: [],
    requests: [],
    failures: 0,
  };
}

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  const forbidden = async () => assert.fail('Audit cannot write or recover tasks');
  return {
    valid: async () => true,
    observe: async () => new Map([[gate, { done: true, detail: 'Private title' }]]),
    inspect: async () => 'completed',
    goal: forbidden,
    workflow: forbidden,
    receipt: forbidden,
    dispatch: forbidden,
    cancel: forbidden,
    ...overrides,
  };
}

describe('Completed appointment follow-up', () => {
  it('checks only pinned owner evidence and the original task object without editing history', async () => {
    const a = plan();
    const original = structuredClone(a);
    const seen: Step[] = [];
    const proof = evidence({
      async observe(owner, current, labels) {
        assert.equal(owner, 'owner');
        assert.equal(current, a);
        assert.deepEqual(labels, [gate]);
        return new Map([[gate, { done: true, detail: 'Private title' }]]);
      },
      async inspect(owner, id, step, current) {
        assert.equal(owner, 'owner');
        assert.equal(current, a);
        assert.equal(id, 'scheduler-task');
        seen.push(step);
        return 'completed';
      },
    });
    const result = await inspectAppointment('owner', a, proof, now);
    assert.deepEqual(result, { message: '', next: now + 3_600_000 });
    assert.equal(seen.length, 1);
    assert.equal(seen[0], a.steps[1]);
    assert.deepEqual(a, original);
  });

  it('schedules one hourly check and a final check before the pinned repeated hour', async () => {
    const a = plan();
    const last = Date.parse(start) - 900_000;
    assert.equal(nextAppointmentAudit(a, now), now + 3_600_000);
    assert.equal(nextAppointmentAudit(a, last - 600_000), last);
    assert.equal(nextAppointmentAudit(a, last), undefined);
    assert.deepEqual(await inspectAppointment('owner', a, evidence(), last), {
      message: '',
      next: undefined,
    });
    a.expiresAt = new Date(now + 1_000).toISOString();
    assert.equal(nextAppointmentAudit(a, now), undefined);
  });

  it('refuses other destinations, unfinished or expired plans, and unrelated or missing receipts', async () => {
    const fixture = plan();
    const [event, reminder] = fixture.steps;
    const cases: Partial<Assignment>[] = [
      { assistantId: 'other' },
      { projectId: 'other' },
      { status: 'paused' },
      { expiresAt: then },
      { steps: [reminder, event] },
      { steps: [{ ...event, label: gate + ' private' }, reminder] },
      { steps: [event, { ...reminder, executionId: undefined }] },
      { steps: [event, { ...reminder, authorizedAt: undefined }] },
      { steps: [event, { ...reminder, status: 'running' }] },
    ];
    let reads = 0;
    const proof = evidence({
      valid: async () => {
        reads++;
        return true;
      },
    });
    for (const change of cases) {
      assert.equal(await inspectAppointment('owner', { ...fixture, ...change }, proof, now), undefined);
    }
    assert.equal(await inspectAppointment('owner', fixture, proof, Date.parse(start)), undefined);
    assert.equal(reads, 0);
  });

  it('reports conflicting calendar and scheduler evidence without exposing provider contents', async () => {
    const proof = evidence({
      observe: async () => new Map([[gate, { done: false, detail: 'Private invitation' }]]),
      inspect: async () => {
        throw new AppError(409, 'Private edit');
      },
    });
    const result = await inspectAppointment('owner', plan(), proof, now);
    assert.match(result!.message, /appointment time changed/);
    assert.match(result!.message, /scheduled reminder changed/);
    assert.doesNotMatch(result!.message, /Private|d56ed|scheduler-task|delivered/);
    assert.equal(result!.next, now + 3_600_000);
  });

  it('keeps outages and revoked access distinct from confirmed changes', async () => {
    const outage = async () => {
      throw new Error('Private upstream failure');
    };
    for (const proof of [
      evidence({ observe: outage, inspect: outage }),
      evidence({ observe: async () => new Map(), inspect: async () => 'unknown' }),
    ]) {
      const result = await inspectAppointment('owner', plan(), proof, now);
      assert.match(result!.message, /Could not verify the original appointment/);
      assert.match(result!.message, /Could not verify the scheduled reminder/);
      assert.doesNotMatch(result!.message, /changed|cancelled|Private|delivered/);
    }
    const revoked = evidence({ visible: async () => false, observe: outage, inspect: outage });
    assert.equal(await inspectAppointment('owner', plan(), revoked, now), undefined);
  });
});
