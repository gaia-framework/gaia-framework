import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { parseSseEvent, recordBenchmarkEvent, buildBenchmarkResult } from '../../acceptance/kubernetes/support/streamBenchmark.ts';

describe('Kubernetes bounded stream benchmark evidence', () => {
    it('rejects invalid or unsafe event sequence identities', () => {
        for (const sequence of ['0', '-1', '1.5', 'NaN', '9007199254740992'])
            assert.throws(() => parseSseEvent(`id: ${sequence}\nevent: response.delta`), /invalid sequence/);
        assert.deepEqual(parseSseEvent('id: 12\nevent: run.completed'), { sequence: 12, type: 'run.completed' });
    });
    it('rejects repeated or reordered frames without advancing terminal evidence', () => {
        const benchmark = { lastSequence: 2, deltaArrivalTimes: [] as number[] };
        for (const sequence of [1, 2])
            assert.throws(() => recordBenchmarkEvent({ sequence, type: 'response.delta' }, benchmark), /duplicated or reordered/);
        assert.equal(benchmark.deltaArrivalTimes.length, 0);
        assert.equal(recordBenchmarkEvent({ sequence: 3, type: 'run.completed' }, benchmark), 'run.completed');
    });
    it('requires completed terminal status and exact delta coverage', () => {
        const benchmark = { lastSequence: 4, deltaArrivalTimes: [10, 20, 50] };
        assert.throws(() => buildBenchmarkResult('run.cancelled', benchmark, 3, 0), /unexpected terminal/);
        assert.throws(() => buildBenchmarkResult('run.completed', benchmark, 4, 0), /expected 4/);
        const result = buildBenchmarkResult('run.completed', benchmark, 3, 0);
        assert.equal(result.deltas, 3);
        assert.equal(result.firstDeltaMs, 10);
        assert.equal(result.interArrivalP50Ms, 10);
        assert.equal(result.interArrivalP95Ms, 30);
        assert.equal(result.lastSequence, 4);
    });
});
