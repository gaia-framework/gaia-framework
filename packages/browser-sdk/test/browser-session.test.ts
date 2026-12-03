import { NoopBroadcastChannel, requestUrl } from './browser-fixtures.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserTransport, GaiaFrameworkClient } from '../dist/index.js';

class LockManager {
    #tails = new Map<string, Promise<void>>();

    async request<T>(name: string, operation: () => Promise<T>): Promise<T> {
        const previous = this.#tails.get(name) ?? Promise.resolve();
        let release: () => void = () => assert.fail('Lock release was not initialized');
        const current = new Promise<void>(resolve => {
            release = resolve;
        });
        this.#tails.set(name, previous.then(() => current));
        await previous;
        try {
            return await operation();
        }
        finally {
            release();
            if (this.#tails.get(name) === current)
                this.#tails.delete(name);
        }
    }
}

function createCookieTransport() {
    return new BrowserTransport({
        endpoint: 'https://api.example.test/v1',
        auth: { session: { mode: 'cookies', clientId: 'gaia-web' } },
    });
}

test('signed-out registration sends one public request and preserves server rejection', async t => {
    const client = new GaiaFrameworkClient({
        endpoint: 'https://api.example.test/v1',
        auth: { session: { mode: 'cookies', clientId: 'gaia-web' } },
    });
    t.after(() => client.setAuth(undefined));
    const register = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        assert.equal(requestUrl(input).pathname, '/v1/users/register');
        assert.equal(init?.method, 'POST');
        assert.equal(new Headers(init?.headers).has('X-GAIA-CSRF'), false);
        return Response.json({ error: 'Registration restricted' }, { status: 403 });
    });

    await assert.rejects(client.users.registerUser('owner@example.test', 'example-password'), /403 Registration restricted/);
    assert.equal(register.mock.callCount(), 1);
});

test('coordinates refresh across tabs and rotates the cookie only once', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalNavigator = globalThis.navigator;
    const originalBroadcastChannel = globalThis.BroadcastChannel;
    const locks = new LockManager();
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    let resourceAttempts = 0;
    let sessionChecks = 0;
    let refreshes = 0;
    globalThis.fetch = async (url) => {
        const path = requestUrl(url).pathname;
        if (path.endsWith('/resource')) {
            resourceAttempts += 1;
            return new Response(null, { status: resourceAttempts <= 2 ? 401 : 200 });
        }
        if (path.endsWith('/auth/session')) {
            sessionChecks += 1;
            return Response.json({ csrfToken: `csrf-${sessionChecks}`, expiresIn: refreshes ? 900 : 30 });
        }
        if (path.endsWith('/auth/session/refresh')) {
            refreshes += 1;
            return Response.json({ csrfToken: 'csrf-rotated', expiresIn: 900 });
        }
        throw new Error(`Unexpected request: ${url}`);
    };
    const first = createCookieTransport();
    const second = createCookieTransport();
    t.after(() => {
        first.clearAuth();
        second.clearAuth();
        globalThis.fetch = originalFetch;
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
        globalThis.BroadcastChannel = originalBroadcastChannel;
    });
    const responses = await Promise.all([
        first.request('/resource', { method: 'GET' }),
        second.request('/resource', { method: 'GET' }),
    ]);
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    assert.equal(refreshes, 1);
    assert.equal(sessionChecks, 2);
});

test('does not replay a state-changing request after an authenticated 401', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalBroadcastChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    let mutationAttempts = 0;
    let refreshes = 0;
    globalThis.fetch = async (url) => {
        const path = requestUrl(url).pathname;
        if (path.endsWith('/auth/session')) {
            return Response.json({ csrfToken: 'csrf', expiresIn: 900 });
        }
        if (path.endsWith('/auth/session/refresh')) {
            refreshes += 1;
            return Response.json({ csrfToken: 'rotated', expiresIn: 900 });
        }
        if (path.endsWith('/mutation')) {
            mutationAttempts += 1;
            return new Response(null, { status: 401 });
        }
        throw new Error(`Unexpected request: ${url}`);
    };
    const transport = createCookieTransport();
    t.after(() => {
        transport.clearAuth();
        globalThis.fetch = originalFetch;
        globalThis.BroadcastChannel = originalBroadcastChannel;
    });
    const response = await transport.request('/mutation', { method: 'POST', body: '{}' });
    assert.equal(response.status, 401);
    assert.equal(mutationAttempts, 1);
    assert.equal(refreshes, 0);
});

test('treats logout as complete when the browser session is already absent', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalBroadcastChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    let logoutAttempts = 0;
    globalThis.fetch = async (url) => {
        const path = requestUrl(url).pathname;
        if (path.endsWith('/auth/session'))
            return new Response(null, { status: 401 });
        if (path.endsWith('/auth/logout')) {
            logoutAttempts += 1;
            return new Response(null, { status: 401 });
        }
        throw new Error(`Unexpected request: ${url}`);
    };
    const transport = createCookieTransport();
    t.after(() => {
        transport.clearAuth();
        globalThis.fetch = originalFetch;
        globalThis.BroadcastChannel = originalBroadcastChannel;
    });
    const response = await transport.request('/auth/logout', { method: 'POST' });
    assert.equal(response.status, 401);
    assert.equal(logoutAttempts, 0);
});

test('does not treat a browser session outage as a completed logout', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalBroadcastChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    globalThis.fetch = async () => new Response(null, { status: 503 });
    const transport = createCookieTransport();
    t.after(() => {
        transport.clearAuth();
        globalThis.fetch = originalFetch;
        globalThis.BroadcastChannel = originalBroadcastChannel;
    });
    await assert.rejects(transport.request('/auth/logout', { method: 'POST' }), error => error instanceof Error && error.name === 'BrowserSessionBootstrapError' && 'status' in error && error.status === 503);
});

test('restores an expired browser access cookie through the refresh session', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalBroadcastChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    let sessionChecks = 0;
    let refreshes = 0;
    globalThis.fetch = async (url) => {
        const path = requestUrl(url).pathname;
        if (path.endsWith('/auth/session')) {
            sessionChecks += 1;
            return sessionChecks < 3
                ? new Response(null, { status: 401 })
                : Response.json({ csrfToken: 'csrf-restored', expiresIn: 900 });
        }
        if (path.endsWith('/auth/session/refresh')) {
            refreshes += 1;
            return Response.json({ csrfToken: 'csrf-rotated', expiresIn: 900 });
        }
        throw new Error(`Unexpected request: ${url}`);
    };
    const transport = createCookieTransport();
    t.after(() => {
        transport.clearAuth();
        globalThis.fetch = originalFetch;
        globalThis.BroadcastChannel = originalBroadcastChannel;
    });
    const response = await transport.request('/auth/session', { method: 'GET' });
    assert.equal(response.status, 200);
    assert.equal(sessionChecks, 3);
    assert.equal(refreshes, 1);
});

test('bounds session restoration to one failed refresh attempt', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalBroadcastChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    let sessionChecks = 0;
    let refreshes = 0;
    globalThis.fetch = async (url) => {
        const path = requestUrl(url).pathname;
        if (path.endsWith('/auth/session')) {
            sessionChecks += 1;
            return new Response(null, { status: 401 });
        }
        if (path.endsWith('/auth/session/refresh')) {
            refreshes += 1;
            return new Response(null, { status: 401 });
        }
        throw new Error(`Unexpected request: ${url}`);
    };
    const transport = createCookieTransport();
    t.after(() => {
        transport.clearAuth();
        globalThis.fetch = originalFetch;
        globalThis.BroadcastChannel = originalBroadcastChannel;
    });
    const response = await transport.request('/auth/session', { method: 'GET' });
    assert.equal(response.status, 401);
    assert.equal(sessionChecks, 2);
    assert.equal(refreshes, 1);
});
