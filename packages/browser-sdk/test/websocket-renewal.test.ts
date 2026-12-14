import { NoopBroadcastChannel, requestUrl } from './browser-fixtures.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserTransport } from '../dist/index.js';

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

for (const lifetime of [300, 900]) {
    test(`two tabs share one rotation per renewal at a ${lifetime}s token lifetime`, async t => {
        const channels: BroadcastChannel[] = [];
        const messages: Array<() => void> = [];
        const previous = globalThis.BroadcastChannel;
        globalThis.BroadcastChannel = class extends NoopBroadcastChannel {
            constructor(name: string) {
                super(name);
                channels.push(this);
            }

            postMessage(data: unknown) {
                for (const channel of channels) {
                    if (channel !== this && channel.name === this.name)
                        messages.push(() => channel.onmessage?.(new MessageEvent('message', { data })));
                }
            }
        };
        t.after(() => { globalThis.BroadcastChannel = previous; });

        let rotations = 0, exchanges = 0, expiresIn = 30;
        const closes: number[] = [];
        const authorities = [0, 0];
        const tabs = authorities.map((_, tab) => {
            const transport = new BrowserTransport({ endpoint: 'https://api.gaia.test/api/v1',
                auth: { session: { mode: 'cookies', clientId: 'gaia-web' } } });
            const connection = transport.createSocketAuthorization({
                readyState: 1,
                close: () => closes.push(tab),
                send: data => {
                    const command = decodeCommand(String(data));
                    const revision = Number(command.payload.grant);
                    authorities[tab] = revision;
                    connection?.consume(JSON.stringify({ type: 'connection.auth.renewed', id: command.id,
                        payload: challenge(revision) }));
                },
            });
            function challenge(revision: number) {
                return { connectionId: 'tab-' + tab, revision, challenge: String(tab),
                    expiresAt: Date.now() + (revision ? lifetime + revision : 30) * 1000 };
            }
            assert(connection);
            connection.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: challenge(0) }));
            t.after(() => { connection.dispose(); transport.clearAuth(); });
            return transport;
        });
        t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
            const path = requestUrl(url).pathname;
            if (path.endsWith('/resource')) return new Response(null, { status: expiresIn === 30 ? 401 : 200 });
            if (path.endsWith('/auth/session/refresh')) {
                rotations++;
                expiresIn = lifetime;
            } else if (path.endsWith('/auth/websocket/renewal')) {
                exchanges++;
                const tab = Number(JSON.parse(String(init?.body)).challenge);
                if (authorities[tab] >= rotations) return new Response(null, { status: 409 });
                return Response.json({ grant: String(rotations), expiresAt: Date.now() + 60_000 });
            } else assert(path.endsWith('/auth/session'));
            return Response.json({ csrfToken: 'csrf-' + rotations, expiresIn });
        });

        for (const turn of [1, 2]) {
            expiresIn = 30;
            assert.equal((await tabs[turn % 2].request('/resource', { method: 'GET' })).status, 200);
            await settle();
            assert.equal(messages.length, 1);
            expiresIn -= 1; // The session endpoint reports remaining whole seconds.
            messages.shift()!();
            await settle();
            assert.equal(rotations, turn);
            assert.equal(messages.length, 0, 'a notified tab must not rebroadcast a new rotation');
            assert.equal(exchanges, turn * 2);
            assert.deepEqual(authorities, [turn, turn]);
            assert.deepEqual(closes, []);
        }
    });
}

test('renews twice on browser refresh without closing or replacing the socket', async (t) => {
    const previousFetch = globalThis.fetch, previousChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    const transport = new BrowserTransport({ endpoint: 'https://api.gaia.test/api/v1',
        auth: { session: { mode: 'cookies', clientId: 'gaia-web' } } });
    const sent: RenewalCommand[] = [], closes: Parameters<WebSocket['close']>[] = [], calls: Array<{
        path: string;
        init: RequestInit | undefined;
    }> = [];
    const socket = { readyState: 1, send: (data: Parameters<WebSocket['send']>[0]) => sent.push(decodeCommand(String(data))), close: (...args: Parameters<WebSocket['close']>) => closes.push(args) };
    const connection = transport.createSocketAuthorization(socket);
    assert(connection, 'Cookie session socket authorization required');
    t.after(() => {
        connection.dispose();
        transport.clearAuth();
        globalThis.fetch = previousFetch;
        globalThis.BroadcastChannel = previousChannel;
    });
    let refreshes = 0, resources = 0;
    globalThis.fetch = async (url, init) => {
        const path = requestUrl(url).pathname;
        calls.push({ path, init });
        if (path.endsWith('/resource'))
            return new Response(null, { status: ++resources % 2 ? 401 : 200 });
        if (path.endsWith('/auth/session'))
            return Response.json({ csrfToken: 'initial', expiresIn: 30 });
        if (path.endsWith('/auth/session/refresh'))
            return Response.json({ csrfToken: 'csrf-' + ++refreshes, expiresIn: 900 });
        if (path.endsWith('/auth/websocket/renewal')) {
            assert.equal(new Headers(init?.headers).get('X-GAIA-CSRF'), 'csrf-' + refreshes);
            assert.equal(init?.credentials, 'include');
            assert.equal(new Headers(init?.headers).get('Authorization'), null);
            return Response.json({ grant: 'grant-' + refreshes, expiresAt: Date.now() + 60000 });
        }
        throw new Error('Unexpected request');
    };
    const initial = { connectionId: 'connection', revision: 0, expiresAt: Date.now() + 120000, challenge: 'initial' };
    connection.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: initial }));
    for (let cycle = 1; cycle <= 2; cycle++) {
        await transport.request('/resource', { method: 'GET' });
        await settle();
        assert.equal(sent.length, cycle);
        const command = sent.at(-1);
        assert(command);
        assert.equal(command.payload.grant, 'grant-' + cycle);
        connection.consume(JSON.stringify({ type: 'connection.auth.renewed', id: command.id,
            payload: { ...initial, revision: cycle, expiresAt: initial.expiresAt + 900000 * cycle, challenge: 'next-' + cycle } }));
    }
    assert.equal(refreshes, 2);
    assert.equal(calls.filter(call => call.path.endsWith('/auth/websocket/renewal')).length, 2);
    assert.deepEqual(closes, []);
});

test('logout fences an unfinished refresh and never sends a late renewal', async (t) => {
    const previousFetch = globalThis.fetch, previousChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    const transport = new BrowserTransport({ endpoint: 'https://api.gaia.test/api/v1',
        auth: { session: { mode: 'cookies', clientId: 'gaia-web' } } });
    const sent: unknown[] = [], closes: Parameters<WebSocket['close']>[] = [];
    const connection = transport.createSocketAuthorization({ readyState: 1, send: value => sent.push(value), close: (...args: Parameters<WebSocket['close']>) => closes.push(args) });
    assert(connection, 'Cookie session socket authorization required');
    t.after(() => {
        connection.dispose();
        transport.clearAuth();
        globalThis.fetch = previousFetch;
        globalThis.BroadcastChannel = previousChannel;
    });
    let finish: (value: Response) => void = () => assert.fail('Deferred fetch not initialized');
    globalThis.fetch = async (url) => {
        if (requestUrl(url).pathname.endsWith('/resource'))
            return new Response(null, { status: 401 });
        if (requestUrl(url).pathname.endsWith('/auth/session'))
            return new Promise<Response>(resolve => {
                finish = resolve;
            });
        assert.fail('A cleared session must not refresh or exchange a grant');
    };
    connection.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: { connectionId: 'connection', revision: 0, expiresAt: Date.now() + 120000, challenge: 'initial' } }));
    const response = transport.request('/resource', { method: 'GET' });
    await settle();
    transport.clearAuth();
    finish(Response.json({ csrfToken: 'obsolete', expiresIn: 30 }));
    await response;
    await settle();
    assert.deepEqual(sent, []);
    assert.deepEqual(closes, [[4001, 'Session ended']]);
});

test('checking a still-fresh cookie does not announce renewed socket authority', async (t) => {
    const previousFetch = globalThis.fetch, previousChannel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = NoopBroadcastChannel;
    const transport = new BrowserTransport({ endpoint: 'https://api.gaia.test/api/v1',
        auth: { session: { mode: 'cookies', clientId: 'gaia-web' } } });
    const sent: unknown[] = [], calls: string[] = [];
    const connection = transport.createSocketAuthorization({ readyState: 1, send: value => sent.push(value), close: () => {
        } });
    assert(connection, 'Cookie session socket authorization required');
    t.after(() => {
        connection.dispose();
        transport.clearAuth();
        globalThis.fetch = previousFetch;
        globalThis.BroadcastChannel = previousChannel;
    });
    globalThis.fetch = async (url) => {
        const path = requestUrl(url).pathname;
        calls.push(path);
        if (path.endsWith('/auth/session'))
            return Response.json({ csrfToken: 'unchanged', expiresIn: 800 });
        return new Response(null, { status: 401 });
    };
    connection.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: { connectionId: 'connection', revision: 0, expiresAt: Date.now() + 800000, challenge: 'initial' } }));
    await transport.request('/resource', { method: 'GET' });
    await settle();
    assert.equal(calls.some(path => path.endsWith('/auth/websocket/renewal')), false);
    assert.deepEqual(sent, []);
});

interface RenewalCommand {
    id: string;
    payload: {
        grant: string;
    };
}

function decodeCommand(raw: string): RenewalCommand {
    const value: unknown = JSON.parse(raw);
    assert(value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && 'payload' in value);
    const payload = value.payload;
    assert(payload !== null && typeof payload === 'object' && 'grant' in payload && typeof payload.grant === 'string');
    return { id: value.id, payload: { grant: payload.grant } };
}
