import assert from 'node:assert/strict';

const parsedEndpoints = JSON.parse(process.env.GAIA_CONFIG_voiceMedia_worker_endpoints ?? 'null') as unknown;
const secret = process.env.GAIA_CONFIG_voiceMedia_worker_sharedSecret;
const results: Array<{
    endpoint: string;
    tls: string;
    ready: Record<string, unknown>;
    unauthenticatedDrain: number;
}> = [];

assert(Array.isArray(parsedEndpoints) && parsedEndpoints.every((endpoint: unknown) => typeof endpoint === 'string'));

const endpoints = parsedEndpoints as string[];

assert.equal(process.env.GAIA_PROCESS_ROLE, 'api');

assert.equal(process.env.GAIA_CONFIG_voiceMedia_worker_mode, 'external');

assert.equal(endpoints.length, 2);

for (const endpoint of endpoints) {
    const url = new URL('/health/ready', endpoint);
    url.protocol = 'https:';
    const ready = await fetch(url, { signal: AbortSignal.timeout(5000) });
    assert.equal(ready.status, 200);
    const body: unknown = await ready.json();
    assert(body !== null && typeof body === 'object' && !Array.isArray(body) && 'status' in body);
    assert.equal(body.status, 'ready');
    url.pathname = '/control/drain';
    const unauthenticated = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5000) });
    assert.equal(unauthenticated.status, 401);
    assert(secret !== undefined && secret.length >= 32);
    results.push({ endpoint, tls: 'verified', ready: body as Record<string, unknown>, unauthenticatedDrain: 401 });
}

console.log(JSON.stringify({ schemaVersion: 1, checks: results }));
