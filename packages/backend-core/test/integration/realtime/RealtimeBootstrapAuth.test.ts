import assert from 'node:assert/strict';
import { startRealtimeBootstrapFixture } from './support/RealtimeBootstrapFixture.js';

const requests = [
  { path: '/realtime/sessions', contentType: 'application/json', body: '{}' },
  { path: '/realtime', contentType: 'application/sdp', body: 'v=0\r\nfixture-offer\r\n' },
  { path: '/realtime', contentType: 'application/json', body: JSON.stringify({ offer: 'v=0\r\n' }) },
];

describe('Realtime bootstrap authentication over HTTP', () => {
  let fixture: Awaited<ReturnType<typeof startRealtimeBootstrapFixture>>;

  beforeEach(async () => { fixture = await startRealtimeBootstrapFixture(); });
  afterEach(async () => { await fixture.close(); });

  async function post(request: typeof requests[number], headers: Record<string, string | undefined> = {}) {
    const suppliedHeaders = Object.fromEntries(
      Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
    return fetch(`${fixture.endpoint}${request.path}`, {
      method: 'POST',
      headers: { 'Content-Type': request.contentType, ...suppliedHeaders },
      body: request.body,
    });
  }

  function assertProviderNotCalled() {
    assert.equal(fixture.provider.createRealtimeSession.callCount, 0);
    assert.equal(fixture.provider.handleWebRtcOffer.callCount, 0);
  }

  for (const request of requests) {
    const label = `${request.path} (${request.contentType})`;

    it(`rejects anonymous and invalid bearer calls before provider work: ${label}`, async () => {
      for (const headers of [{}, { Authorization: 'Bearer invalid' }]) {
        const response = await post(request, headers);
        assert.equal(response.status, 401);
        assert.match(response.headers.get('www-authenticate') ?? '', /^Bearer /);
        assert.match(((await response.json()) as { error: string }).error, /Unauthorized/);
      }
      assertProviderNotCalled();
    });

    it(`rejects invalid cookie CSRF/origin/session combinations: ${label}`, async () => {
      const valid = {
        Cookie: `gaia_access=${fixture.token}`,
        Origin: fixture.origin,
        'X-GAIA-CSRF': fixture.cookies.createCsrfToken('realtime-session'),
      };
      const cases = [
        { ...valid, 'X-GAIA-CSRF': '' },
        { ...valid, 'X-GAIA-CSRF': 'invalid' },
        { ...valid, 'X-GAIA-CSRF': fixture.cookies.createCsrfToken('other-session') },
        { ...valid, 'X-GAIA-CSRF': fixture.cookies.createCsrfToken('realtime-session', new Date(0)) },
        { ...valid, Origin: '' },
        { ...valid, Origin: 'https://untrusted.example' },
        { ...valid, 'Sec-Fetch-Site': 'cross-site' },
        { ...valid, 'X-GAIA-CSRF': '', Authorization: `Bearer ${fixture.token}` },
      ];
      for (const headers of cases) {
        const response = await post(request, headers);
        assert.equal(response.status, 403);
        assert.equal(((await response.json()) as { code: string }).code, 'csrf_validation_failed');
      }
      assertProviderNotCalled();
    });

    it(`accepts bearer, full API key and CSRF-protected cookie clients: ${label}`, async () => {
      for (const headers of [
        { Authorization: `Bearer ${fixture.token}` },
        { 'X-API-Key': 'sk-gaia-bootstrap-fixture' },
        { Authorization: 'Bearer sk-gaia-bootstrap-fixture' },
        { Cookie: `gaia_access=${fixture.token}`, Origin: fixture.origin,
          'X-GAIA-CSRF': fixture.cookies.createCsrfToken('realtime-session') },
      ]) {
        const response = await post(request, headers);
        assert.equal(response.status, 200, await response.clone().text());
        if (request.path.endsWith('/sessions'))
          assert.equal(await response.json(), 'fixture-ephemeral-secret');
        else
          assert.equal(await response.text(), 'v=0\r\nfixture-answer\r\n');
      }
      const calls = request.path.endsWith('/sessions')
        ? fixture.provider.createRealtimeSession : fixture.provider.handleWebRtcOffer;
      assert.equal(calls.callCount, 4);
      if (request.contentType === 'application/sdp')
        assert.equal(fixture.provider.handleWebRtcOffer.firstCall.args[0], request.body);
    });

    it(`rejects expired/revoked sessions and scoped keys: ${label}`, async () => {
      const expired = fixture.tokens.generateBearerToken(fixture.claims, -1).token;
      assert.equal((await post(request, { Authorization: `Bearer ${expired}` })).status, 401);
      assert.equal((await post(request, { 'X-API-Key': 'sk-gaia-scoped-fixture' })).status, 403);
      fixture.sessions.validateActive.resolves(false);
      assert.equal((await post(request, { Authorization: `Bearer ${fixture.token}` })).status, 401);
      assertProviderNotCalled();
    });
  }

  it('keeps provider discovery public without issuing credentials', async () => {
    const response = await fetch(`${fixture.endpoint}/realtime/providers`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { providers: [] });
    assertProviderNotCalled();
  });
});
