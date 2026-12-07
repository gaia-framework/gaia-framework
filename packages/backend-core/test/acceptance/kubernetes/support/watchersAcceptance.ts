import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { acceptanceFetch, pathSegment } from './acceptanceHttp.ts';
import { jsonObject, objectArray, requestAcceptanceJson } from './acceptanceTypes.ts';

export async function verifyWatcherDelivery(baseUrl: string, token: string, timeoutMs: number): Promise<void> {
    const path = '/api/v1/watchers';
    const topic = 'Kubernetes acceptance';
    const result = await requestAcceptanceJson(baseUrl, path, token, {
        method: 'POST',
        body: {
            name: topic,
            instruction: 'Notify once when the context lookup returns the requested topic.',
            observe: { kind: 'tool', function: 'approval_safe_context_lookup', arguments: { topic } },
            schedule: { intervalSeconds: 5 },
            firstCheck: 'baseline',
            comparison: { field: 'topic', operator: 'equals', value: topic },
            repeat: 'once',
        },
    }, timeoutMs, jsonObject, 201);
    const watcherPath = path + '/' + pathSegment(jsonObject(result.watcher).id, 'watcher id');
    try {
        const deadline = Date.now() + timeoutMs;
        do {
            const history = await requestAcceptanceJson(baseUrl, watcherPath + '/checks', token, {}, timeoutMs, jsonObject);
            const checks = objectArray(history.checks);
            const delivered = checks.find(check => check.deliveryStatus === 'delivered');
            if (delivered) {
                const baseline = checks.find(check => check.decision === 'quiet');
                assert.ok(baseline);
                assert.equal(checks.length, 2);
                assert.equal(baseline.priorCheckId, null);
                assert.equal(delivered.priorCheckId, baseline.id);
                assert.equal(delivered.decision, 'notify');
                assert.ok(delivered.deliveryId);
                return;
            }
            assert.ok(!checks.some(check => check.status === 'failed'), 'Watcher observation failed');
            await delay(1000);
        } while (Date.now() < deadline);
        throw new Error('Watcher did not establish a baseline and deliver its match before the deadline');
    } finally {
        const response = await acceptanceFetch(baseUrl, watcherPath, {
            method: 'DELETE', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(timeoutMs),
        });
        assert.ok(response.ok, 'Could not remove the acceptance watcher');
    }
}
