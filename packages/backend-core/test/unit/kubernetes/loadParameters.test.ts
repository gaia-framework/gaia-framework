import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { acceptanceLoadParameters } from '../../acceptance/kubernetes/support/loadParameters.ts';

describe('Disposable Kubernetes acceptance load bounds', () => {
    const environment = { GAIA_ACCEPTANCE_BASE_URL: 'http://127.0.0.1:3001/' };
    it('preserves the finite release-gate defaults and fixed target origin', () => {
        assert.deepEqual(acceptanceLoadParameters(environment), { baseUrl: 'http://127.0.0.1:3001', durationMs: 90000, concurrency: 40 });
    });
    it('rejects vacuous, unbounded and malformed workloads before requests', () => {
        for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '']) {
            assert.throws(() => acceptanceLoadParameters({ ...environment, GAIA_ACCEPTANCE_LOAD_DURATION_MS: value }), RangeError);
            assert.throws(() => acceptanceLoadParameters({ ...environment, GAIA_ACCEPTANCE_LOAD_CONCURRENCY: value }), RangeError);
        }
        assert.throws(() => acceptanceLoadParameters({ ...environment, GAIA_ACCEPTANCE_LOAD_DURATION_MS: '300001' }), RangeError);
        assert.throws(() => acceptanceLoadParameters({ ...environment, GAIA_ACCEPTANCE_LOAD_CONCURRENCY: '201' }), RangeError);
    });
});
