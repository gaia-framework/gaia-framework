import assert from 'node:assert/strict';
import { verifyCoordination, type CoordinationEvent } from '../../../acceptance/providers/support/CoordinationEvidence.ts';

describe('Coordination qualification evidence', () => {
  const workers = () => new Map([
    ['producer-run', 'producer'], ['specialist-run', 'specialist'], ['integrator-run', 'integrator'],
  ]);
  const events = (): CoordinationEvent[] => [
    { operation: 'write', runId: 'producer-run', file: 'producer.json' },
    { operation: 'write', runId: 'producer-run', file: 'shared.json', content: '{"producer":17}' },
    { operation: 'read', runId: 'specialist-run', file: 'shared.json', content: '{"producer":17}' },
    { operation: 'write', runId: 'specialist-run', file: 'shared.json' },
    { operation: 'write', runId: 'specialist-run', file: 'specialist.json' },
    { operation: 'read', runId: 'integrator-run', file: 'producer.json' },
    { operation: 'read', runId: 'integrator-run', file: 'specialist.json' },
    { operation: 'write', runId: 'integrator-run', file: 'derived.json' },
    { operation: 'validate', runId: 'parent', passed: true },
  ];

  it('accepts ordered edits by distinct workers and parent validation', () => {
    verifyCoordination(events(), workers(), 'parent');
  });

  it('rejects two assignments of one worker masquerading as distinct editors', () => {
    const assignments = workers();

    assignments.set('specialist-run', 'producer');
    assert.throws(() => verifyCoordination(events(), assignments, 'parent'), /distinct workers/);
  });

  it('rejects an editor doing the third worker\'s dependent assignment', () => {
    const assignments = workers();

    assignments.set('integrator-run', 'producer');
    assert.throws(() => verifyCoordination(events(), assignments, 'parent'), /third worker/);
  });

  it('rejects stale shared reads, missing prerequisite reads and missing parent validation', () => {
    const stale = events();

    stale[2].content = '{}';
    assert.throws(() => verifyCoordination(stale, workers(), 'parent'), /read the first edit/);
    assert.throws(() => verifyCoordination(events().filter(event => event.file !== 'producer.json'
      || event.operation !== 'read'), workers(), 'parent'));
    assert.throws(() => verifyCoordination(events().filter(event => event.operation !== 'validate'), workers(), 'parent'));
  });
});
