import { expect } from 'chai';
import { calendarGate } from './CalendarGate.js';

describe('Calendar appointment gate', () => {
  const id = 'd56ed98e-deaf-4ee9-8551-2dc203dc3d52';
  const now = Date.parse('2027-11-07T04:00:00Z');
  const starts = '2027-11-07T01:30:00-04:00';
  const label = 'appointment ' + id + ' 3 ' + starts;
  const meeting = {
    id,
    revision: 3,
    kind: 'meeting',
    classification: 'verified',
    state: 'active',
    projectId: null,
    assistantId: null,
    expiresAt: '2027-11-07T05:30:00.000Z',
    verifiedAt: new Date(now).toISOString(),
    evidence: [{ source: 'calendar:primary', excerpt: 'Private invitation text' }],
  };

  it('pins the exact occurrence, rechecks the owner and never persists personal calendar data', async () => {
    const result = await calendarGate(
      {
        async get(owner, item) {
          expect([owner, item]).to.deep.equal(['owner', id]);
          return meeting;
        },
      },
      'owner',
      {},
      label,
      now,
    );
    expect(result).to.deep.equal({
      done: true,
      detail: 'Calendar occurrence verified for 2027-11-07T05:30:00.000Z.',
    });
  });

  it('distinguishes a newly verified time even in the repeated autumn hour', async () => {
    for (const revision of [3, 4]) {
      const read = { get: async () => ({ ...meeting, revision, expiresAt: '2027-11-07T01:30:00-05:00' }) };
      expect(await calendarGate(read, 'owner', {}, label, now)).to.deep.equal({
        done: false,
        detail: 'The appointment time changed. Review the plan.',
      });
    }
  });

  it('does not infer a move from stale, unrelated, inaccessible or dismissed events', async () => {
    const later = '2027-11-07T01:30:00-05:00';
    for (const change of [
      { expiresAt: later, revision: 2 },
      { expiresAt: later, projectId: id },
      { expiresAt: later, id: '1404ab40-9d98-40c2-a013-2d0156e8d3a0' },
      { expiresAt: later, verifiedAt: new Date(now - 61_000).toISOString() },
      { expiresAt: later, evidence: [] },
      { expiresAt: '2027-11-07T03:30:00Z' },
      { revision: 4 },
      { state: 'dismissed' },
      { classification: 'predicted' },
      { verifiedAt: new Date(now - 61_000).toISOString() },
      { kind: 'dependency' },
      { projectId: id },
      { evidence: [{ source: 'document:foo' }] },
    ]) {
      const read = { get: async () => ({ ...meeting, ...change }) };
      expect(await calendarGate(read, 'owner', {}, label, now)).to.equal(undefined);
    }
  });

  it('does not query other destinations, malformed references or past events', async () => {
    let reads = 0;
    const read = {
      get: async () => {
        reads++;
        return meeting;
      },
    };
    await calendarGate(read, 'owner', { projectId: id }, label, now);
    await calendarGate(read, 'owner', { assistantId: id }, label, now);
    await calendarGate(read, 'owner', {}, label + ' extra', now);
    await calendarGate(read, 'owner', {}, label, Date.parse(starts));
    expect(reads).to.equal(0);
  });

  it('does not treat provider failure or revoked access as success', async () => {
    const read = {
      get: async () => {
        throw new Error('source unavailable');
      },
    };
    expect(await calendarGate(read, 'owner', {}, label, now)).to.equal(undefined);
  });
});
