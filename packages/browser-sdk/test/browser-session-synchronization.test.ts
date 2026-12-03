import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { BrowserTransport, GaiaFrameworkClient } from '../dist/index.js';
import { NoopBroadcastChannel, requestUrl } from './browser-fixtures.js';

const endpoint = 'https://api.example.test/v1';
const cookieAuth = { session: { mode: 'cookies', clientId: 'gaia-web' } } as const;
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(t: TestContext, channel: typeof NoopBroadcastChannel = NoopBroadcastChannel) {
    const originalFetch = globalThis.fetch;
    const originalChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = channel;
    const transport = new BrowserTransport({ endpoint, auth: cookieAuth });
    t.after(() => {
        transport.clearAuth();
        globalThis.fetch = originalFetch;
        globalThis.BroadcastChannel = originalChannel;
    });
    return transport;
}

test('synchronizes a new-tab cookie session before the next protected mutation', async t => {
    const transport = fixture(t);
    let currentCsrf = 'old-session';
    const calls: Array<{ path: string; csrf: string | null }> = [];
    globalThis.fetch = async (url, init) => {
        const path = requestUrl(url).pathname;
        const csrf = new Headers(init?.headers).get('X-GAIA-CSRF');
        calls.push({ path, csrf });
        if (path.endsWith('/auth/session')) {
            assert.equal(init?.credentials, 'include');
            return Response.json({ csrfToken: currentCsrf, expiresIn: 900 });
        }
        if (path.endsWith('/mutation'))
            return new Response(null, { status: csrf === currentCsrf ? 200 : 403 });
        if (path.endsWith('/history'))
            return Response.json([]);
        assert.fail(`Unexpected request: ${path}`);
    };
    assert.equal((await transport.request('/mutation', { method: 'POST' })).status, 200);
    currentCsrf = 'new-tab-session';
    assert.equal((await transport.request('/history', { method: 'GET' })).status, 200);

    await transport.synchronizeBrowserSession();

    assert.equal((await transport.request('/mutation', { method: 'POST' })).status, 200);
    assert.deepEqual(calls.map(call => call.path), [
        '/v1/auth/session', '/v1/mutation', '/v1/history', '/v1/auth/session', '/v1/mutation',
    ]);
    assert.equal(calls.at(-1)?.csrf, 'new-tab-session');
});

for (const status of [401, 403, 503]) {
    test(`session synchronization rejects ${status} without refreshing or dispatching protected work`, async t => {
        const transport = fixture(t);
        const calls: string[] = [];
        globalThis.fetch = async url => {
            calls.push(requestUrl(url).pathname);
            return new Response(null, { status });
        };

        await assert.rejects(transport.synchronizeBrowserSession(), error => error instanceof Error
            && error.name === 'BrowserSessionBootstrapError' && 'status' in error && error.status === status);

        assert.deepEqual(calls, ['/v1/auth/session']);
    });
}

test('session synchronization preserves socket listeners and does not announce renewed authority', async t => {
    const transport = fixture(t);
    const sent: unknown[] = [];
    const closed: unknown[] = [];
    const connection = transport.createSocketAuthorization({ readyState: 1, send: value => sent.push(value), close: (...args) => closed.push(args) });
    assert(connection);
    t.after(() => connection.dispose());
    connection.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: {
        connectionId: 'connection', revision: 0, expiresAt: Date.now() + 800_000, challenge: 'initial',
    } }));
    const calls: string[] = [];
    globalThis.fetch = async url => {
        calls.push(requestUrl(url).pathname);
        return Response.json({ csrfToken: 'new-tab-session', expiresIn: 900 });
    };

    await transport.synchronizeBrowserSession();
    await settle();

    assert.deepEqual(calls, ['/v1/auth/session']);
    assert.deepEqual(sent, []);
    assert.deepEqual(closed, []);
    transport.clearAuth();
    assert.deepEqual(closed, [[4001, 'Session ended']]);
});

for (const oldStatus of [200, 401]) {
    test(`an earlier ${oldStatus} CSRF bootstrap cannot overwrite synchronization or dispatch its mutation`, async t => {
        const transport = fixture(t);
        let finishOld: (response: Response) => void = () => assert.fail('Old bootstrap was not started');
        let sessionChecks = 0;
        const mutationTokens: Array<string | null> = [];
        globalThis.fetch = async (url, init) => {
            if (requestUrl(url).pathname.endsWith('/auth/session')) {
                if (++sessionChecks === 1)
                    return new Promise<Response>(resolve => { finishOld = resolve; });
                return Response.json({ csrfToken: 'new-tab-session', expiresIn: 900 });
            }
            mutationTokens.push(new Headers(init?.headers).get('X-GAIA-CSRF'));
            return new Response(null, { status: 200 });
        };
        const oldMutation = transport.request('/mutation', { method: 'POST' });
        const rejectedOldMutation = assert.rejects(oldMutation, { name: 'BrowserSessionBootstrapError' });
        await settle();

        await transport.synchronizeBrowserSession();
        finishOld(oldStatus === 200 ? Response.json({ csrfToken: 'obsolete', expiresIn: 900 }) : new Response(null, { status: oldStatus }));
        await rejectedOldMutation;
        await transport.request('/mutation', { method: 'POST' });

        assert.deepEqual(mutationTokens, ['new-tab-session']);
    });
}

test('synchronization rejects an invalid bootstrap token without dispatching protected work', async t => {
    const transport = fixture(t);
    const calls: string[] = [];
    globalThis.fetch = async url => {
        calls.push(requestUrl(url).pathname);
        return Response.json({ expiresIn: 900 });
    };

    await assert.rejects(transport.synchronizeBrowserSession(), error => error instanceof Error
        && error.name === 'BrowserSessionBootstrapError' && 'status' in error && error.status === 502);

    assert.deepEqual(calls, ['/v1/auth/session']);
});

test('a stale refresh cannot replace the token accepted by synchronization', async t => {
    const transport = fixture(t);
    let finishOld: (response: Response) => void = () => assert.fail('Old refresh was not started');
    let sessionChecks = 0;
    const mutationTokens: Array<string | null> = [];
    globalThis.fetch = async (url, init) => {
        const path = requestUrl(url).pathname;
        if (path.endsWith('/history'))
            return new Response(null, { status: 401 });
        if (path.endsWith('/auth/session')) {
            if (++sessionChecks === 1)
                return new Promise<Response>(resolve => { finishOld = resolve; });
            return Response.json({ csrfToken: 'new-tab-session', expiresIn: 900 });
        }
        assert(path.endsWith('/mutation'), 'Synchronization must not renew or log in');
        mutationTokens.push(new Headers(init?.headers).get('X-GAIA-CSRF'));
        return new Response(null, { status: 200 });
    };
    const oldRead = transport.request('/history', { method: 'GET' });
    await settle();

    const synchronization = transport.synchronizeBrowserSession();
    await settle();
    finishOld(Response.json({ csrfToken: 'obsolete', expiresIn: 30 }));
    await synchronization;
    assert.equal((await oldRead).status, 401);
    await transport.request('/mutation', { method: 'POST' });

    assert.deepEqual(mutationTokens, ['new-tab-session']);
});

test('finishing a stale refresh preserves coalescing after session invalidation', async t => {
    let authChannel: NoopBroadcastChannel | undefined;
    class SessionChannel extends NoopBroadcastChannel {
        constructor(name = 'fixture') {
            super(name);
            authChannel = this;
        }
    }

    const transport = fixture(t, SessionChannel);
    let finishOld: (response: Response) => void = () => assert.fail('Old refresh was not started');
    let finishCurrent: (response: Response) => void = () => assert.fail('Current refresh was not started');
    let sessionChecks = 0;
    let historyReads = 0;
    globalThis.fetch = async url => {
        if (requestUrl(url).pathname.endsWith('/history'))
            return new Response(null, { status: ++historyReads <= 3 ? 401 : 200 });
        assert(requestUrl(url).pathname.endsWith('/auth/session'));
        switch (++sessionChecks) {
            case 1: return new Promise<Response>(resolve => { finishOld = resolve; });
            case 2: return new Promise<Response>(resolve => { finishCurrent = resolve; });
            default: assert.fail('The current refresh must remain shared');
        }
    };
    const oldRead = transport.request('/history', { method: 'GET' });
    await settle();
    // Isolate stale refresh cleanup from synchronization's separate lock barrier.
    // An external session-ended event invalidates this manager in both lock modes.
    assert(authChannel?.onmessage);
    authChannel.onmessage(new MessageEvent('message', { data: { type: 'session-ended' } }));
    const currentRead = transport.request('/history', { method: 'GET' });
    await settle();
    finishOld(Response.json({ csrfToken: 'obsolete', expiresIn: 900 }));
    assert.equal((await oldRead).status, 401);
    const joinedRead = transport.request('/history', { method: 'GET' });
    await settle();
    assert.equal(sessionChecks, 2);

    finishCurrent(Response.json({ csrfToken: 'new-tab-session', expiresIn: 900 }));

    assert.deepEqual((await Promise.all([currentRead, joinedRead])).map(response => response.status), [200, 200]);
    assert.equal(sessionChecks, 2);
});

test('bearer clients and transports synchronize without browser session requests', async t => {
    fixture(t);
    globalThis.fetch = async () => assert.fail('Bearer mode must not bootstrap a cookie session');
    const auth = { credential: { token: 'access-token' } };
    const transport = new BrowserTransport({ endpoint, auth });
    const client = new GaiaFrameworkClient({ endpoint, auth });
    t.after(() => { transport.clearAuth(); client.clearAuth(); });

    await transport.synchronizeBrowserSession();
    await client.synchronizeBrowserSession();
});

for (const outcome of ['accepted', 'revoked', 'network-failure'] as const) {
    test(`synchronization settles an outstanding refresh POST before reading its resulting cookie: ${outcome}`, async t => {
        const transport = fixture(t);
        let cookie = 'old-session';
        let finishRefresh: () => void = () => assert.fail('Refresh POST was not started');
        let sessionChecks = 0;
        let mutations = 0;
        const order: string[] = [];
        globalThis.fetch = async (url, init) => {
            const path = requestUrl(url).pathname;
            if (path.endsWith('/history')) return new Response(null, { status: 401 });
            if (path.endsWith('/auth/session')) {
                order.push('session-read');
                if (++sessionChecks === 1) return Response.json({ csrfToken: 'old-session', expiresIn: 30 });
                return cookie ? Response.json({ csrfToken: `csrf-${cookie}`, expiresIn: 900 }) : new Response(null, { status: 401 });
            }
            if (path.endsWith('/auth/session/refresh')) {
                order.push('refresh-start');
                return new Promise<Response>((resolve, reject) => {
                    let settled = false;
                    finishRefresh = () => {
                        if (settled) return;
                        settled = true;
                        order.push('refresh-settled');
                        if (outcome === 'network-failure') {
                            reject(new Error('Refresh response lost'));
                            return;
                        }
                        // Model the browser applying Set-Cookie before fetch resolves.
                        cookie = outcome === 'accepted' ? 'late-refreshed-session' : '';
                        resolve(outcome === 'accepted'
                            ? Response.json({ csrfToken: 'obsolete-response-body', expiresIn: 900 })
                            : new Response(null, { status: 401 }));
                    };
                });
            }
            assert(path.endsWith('/mutation'));
            ++mutations;
            assert.equal(new Headers(init?.headers).get('X-GAIA-CSRF'), `csrf-${cookie}`);
            return new Response(null, { status: 200 });
        };
        const oldRead = transport.request('/history', { method: 'GET' }).then(response => response.status, error => error.message);
        await settle();
        cookie = 'new-tab-session';
        let synchronized = false;
        const synchronization = transport.synchronizeBrowserSession().then(() => {
            synchronized = true;
            return transport.request('/mutation', { method: 'POST' });
        });
        const result = synchronization.then(response => response.status, error => error);
        t.after(() => finishRefresh());
        await settle();

        assert.equal(synchronized, false, 'Synchronization must not succeed before the old cookie-writing response settles');
        assert.equal(sessionChecks, 1);
        finishRefresh();
        const final = await result;
        if (outcome === 'revoked') {
            assert.equal(final.name, 'BrowserSessionBootstrapError');
            assert.equal(final.status, 401);
            assert.equal(mutations, 0);
        } else {
            assert.equal(final, 200);
            assert.equal(mutations, 1);
        }
        assert.deepEqual(order, ['session-read', 'refresh-start', 'refresh-settled', 'session-read']);
        assert.equal(await oldRead, outcome === 'network-failure' ? 'Refresh response lost' : 401);
    });
}

test('synchronization crosses the shared refresh lock before its final session read', async t => {
    const transport = fixture(t);
    const previousLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
    let release: () => void = () => assert.fail('Lock barrier was not initialized');
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    const lockNames: string[] = [];
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
        request: (name: string, operation: () => Promise<unknown>) => {
            lockNames.push(name);
            return barrier.then(operation);
        },
    } });
    t.after(() => {
        release();
        if (previousLocks) Object.defineProperty(navigator, 'locks', previousLocks);
        else Reflect.deleteProperty(navigator, 'locks');
    });
    globalThis.fetch = async () => {
        ++requests;
        return Response.json({ csrfToken: 'after-other-tab-refresh', expiresIn: 900 });
    };
    const synchronization = transport.synchronizeBrowserSession();
    await settle();
    assert.equal(requests, 0);
    assert.deepEqual(lockNames, ['gaia-auth-refresh:https://api.example.test:gaia-web']);
    release();
    await synchronization;
    assert.equal(requests, 1);
});
