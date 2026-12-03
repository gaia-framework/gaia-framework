import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { type AddressInfo } from 'node:net';
import { describe, it } from 'mocha';
import { obtainAcceptanceAccessToken } from '../../acceptance/kubernetes/support/acceptanceAuth.ts';
import { jsonObject, objectArray, requestAcceptanceJson } from '../../acceptance/kubernetes/support/acceptanceTypes.ts';

async function fixture(run: (baseUrl: string) => Promise<void>, redirectFailure?: 'state' | 'redirect') {
    let tokenRequests = 0;
    const server: Server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request)
            chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks).toString('utf8');
        response.setHeader('content-type', 'application/json');
        if (request.url === '/api/v1/auth/login') {
            response.setHeader('set-cookie', 'fixture-session=bound; HttpOnly');
            response.end(JSON.stringify({ csrfToken: 'fixture-csrf' }));
        }
        else if (request.url === '/api/v1/oauth/authorize/complete') {
            assert.equal(request.headers.cookie, 'fixture-session=bound');
            assert.equal(request.headers['x-gaia-csrf'], 'fixture-csrf');
            const authorization = jsonObject(JSON.parse(body));
            assert.equal(authorization.code_challenge_method, 'S256');
            assert.equal(authorization.client_id, 'gaia-cli');
            const redirect = new URL(redirectFailure === 'redirect' ? 'https://unrelated.invalid/callback' : 'http://127.0.0.1:49152/callback');
            redirect.searchParams.set('state', redirectFailure === 'state' ? 'wrong-state' : String(authorization.state));
            redirect.searchParams.set('code', 'fixture-code');
            response.end(JSON.stringify({ redirectTo: redirect.href }));
        }
        else if (request.url === '/api/v1/oauth/token') {
            tokenRequests++;
            const form = new URLSearchParams(body);
            assert.equal(form.get('code'), 'fixture-code');
            assert.equal(form.get('client_id'), 'gaia-cli');
            assert(form.get('code_verifier'));
            response.end(JSON.stringify({ access_token: 'fixture-token' }));
        }
        else if (request.url === '/collection')
            response.end('[]');
        else if (request.url === '/rejected') {
            response.statusCode = 503;
            response.end('{"secret":"private-body"}');
        }
        else {
            assert.equal(request.headers.authorization, 'Bearer fixture-token');
            assert.equal(request.headers['content-type'], 'application/json');
            response.end(JSON.stringify({ body: JSON.parse(body) }));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    }
    finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    if (redirectFailure)
        assert.equal(tokenRequests, 0);
}

describe('Kubernetes acceptance HTTP boundaries', () => {
    it('binds browser cookies, CSRF and PKCE before obtaining the CLI bearer token', () => fixture(async (baseUrl) => {
        assert.equal(await obtainAcceptanceAccessToken({ baseUrl, email: 'owner@fixture.invalid', password: 'fixture-password', timeoutMs: 5000 }), 'fixture-token');
        const result = await requestAcceptanceJson(baseUrl, '/echo', 'fixture-token', { method: 'POST', body: { value: 42 } }, 5000, jsonObject);
        assert.deepEqual(result, { body: { value: 42 } });
    }));
    for (const failure of ['state', 'redirect'] as const)
        it(`rejects wrong authorization ${failure} before token exchange`, () => fixture(async (baseUrl) => {
            await assert.rejects(obtainAcceptanceAccessToken({ baseUrl, email: 'owner@fixture.invalid', password: 'fixture-password', timeoutMs: 5000 }), /invalid state|unexpected redirect/);
        }, failure));
    it('keeps object and collection contracts distinct and does not expose rejected response bodies', () => fixture(async (baseUrl) => {
        assert.deepEqual(await requestAcceptanceJson(baseUrl, '/collection', '', {}, 5000, objectArray), []);
        await assert.rejects(requestAcceptanceJson(baseUrl, '/collection', '', {}, 5000, jsonObject), /JSON object/);
        await assert.rejects(requestAcceptanceJson(baseUrl, '/rejected', '', {}, 5000, jsonObject), error => error instanceof Error && error.message === '/rejected returned HTTP 503');
    }));
});
