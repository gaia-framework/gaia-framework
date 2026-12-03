import { expect } from 'chai';
import sinon from 'sinon';
import { createHash } from 'node:crypto';
import { ConfigService } from '@gaia-framework/config';
import { GoogleWorkspaceGatewayImpl } from './GoogleWorkspaceGatewayImpl.js';
import { OAuthRefreshRejectedError } from '../../../../../shared/interfaces/OauthTokenStore.js';

describe('GoogleWorkspaceGatewayImpl', () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let fetchStub: sinon.SinonStub;
  let gateway: GoogleWorkspaceGatewayImpl;
  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('integrations.google.oauth.clientId').returns('workspace-client');
    config.getString.withArgs('integrations.google.oauth.clientSecret').returns('workspace-secret');
    config.getString.withArgs('integrations.google.oauth.redirectUri').returns('https://api.example/integrations/google/oauth/callback');
    fetchStub = sandbox.stub(globalThis, 'fetch');
    gateway = new GoogleWorkspaceGatewayImpl(config);
  });
  afterEach(() => sandbox.restore());

  it('uses server-held PKCE, offline incremental consent and its separate integration client', () => {
    const url = new URL(gateway.authorizationUrl('google:state', 'verifier', ['openid', 'scope'], 'person@example.com'));

    expect(url.origin).to.equal('https://accounts.google.com');
    expect(url.searchParams.get('code_challenge')).to.equal(createHash('sha256').update('verifier').digest('base64url'));
    expect(url.searchParams.get('code_challenge_method')).to.equal('S256');
    expect(url.searchParams.get('include_granted_scopes')).to.equal('true');
    expect(url.searchParams.get('access_type')).to.equal('offline');
    expect(url.searchParams.get('client_id')).to.equal('workspace-client');
    expect(url.searchParams.has('client_secret')).to.equal(false);
  });

  it('preserves omitted refresh/scopes as absent and sends verifier only to the token endpoint', async () => {
    fetchStub.resolves(Response.json({ access_token: 'access', expires_in: 3600 }));

    const tokens = await gateway.exchangeCode('code', 'verifier');

    expect(tokens.refreshToken).to.be.undefined;
    expect(tokens.scopes).to.be.undefined;
    const options = fetchStub.firstCall.args[1] as RequestInit;

    expect(String(options.body)).to.include('code_verifier=verifier').and.include('client_secret=workspace-secret');
    expect(options.redirect).to.equal('error');
  });

  it('normalizes refresh invalid_grant without exposing provider content', async () => {
    fetchStub.resolves(Response.json({ error: 'invalid_grant', error_description: 'private token content' }, { status: 400 }));
    let failure: unknown;

    try { await gateway.refresh('refresh'); } catch (error) { failure = error; }

    expect(failure).to.be.instanceOf(OAuthRefreshRejectedError);
    expect(String(failure)).not.to.include('private token');
  });

  it('uses fixed API hosts, refuses traversal and returns sanitized HTTP failures', async () => {
    fetchStub.resolves(Response.json({ private: 'personal mail' }, { status: 403 }));
    let failure: unknown;

    try { await gateway.json('secret', 'drive', '/files/file', { fields: 'id' }); } catch (error) { failure = error; }

    expect(String(failure)).not.to.include('personal mail').and.not.to.include('secret');
    expect(String(fetchStub.firstCall.args[0])).to.equal('https://www.googleapis.com/drive/v3/files/file?fields=id');
    expect((fetchStub.firstCall.args[1] as RequestInit).headers).to.include({ Authorization: 'Bearer secret' });

    try { await gateway.bytes('secret', 'drive', '/../attacker'); } catch { /* expected */ }

    sinon.assert.calledOnce(fetchStub);
  });

  it('dispatches Calendar PATCH with If-Match, exact notifications and trusted cancellation without retry', async () => {
    const controller = new AbortController();
    fetchStub.resolves(Response.json({ id: 'event' }));

    await gateway.calendar(
      'token',
      'PATCH',
      '/calendars/team%40example.com/events/event',
      { sendUpdates: 'all' },
      { summary: 'After' },
      controller.signal,
      'etag'
    );

    expect(fetchStub.firstCall.args[0]).to.equal('https://www.googleapis.com/calendar/v3/calendars/team%40example.com/events/event?sendUpdates=all');
    const options = fetchStub.firstCall.args[1] as RequestInit;

    expect(options).to.include({ method: 'PATCH', body: '{"summary":"After"}' });
    expect(options.headers).to.include({ 'If-Match': 'etag' });
    controller.abort();

    expect(options.signal?.aborted).to.equal(true);
    fetchStub.resolves(new Response(null, { status: 412 }));
    let failure: unknown;

    try { await gateway.calendar('token', 'PATCH', '/calendars/primary/events/event', {}, { summary: 'After' }); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'calendar_approval_changed');
    sinon.assert.calledTwice(fetchStub);
  });

  it('serializes exact UTC event instants with IANA metadata and copies returned offsets without normalization', async () => {
    const times = {
      start: { dateTime: '2026-11-01T05:30:00.000Z', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-01T06:45:00.000Z', timeZone: 'America/New_York' }
    };
    const returned = {
      start: { dateTime: '2026-11-01T01:30:00-04:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-01T01:45:00-05:00', timeZone: 'America/New_York' }
    };
    fetchStub.resolves(Response.json(returned));

    expect(await gateway.calendar('token', 'POST', '/calendars/primary/events', {}, times)).to.deep.equal(returned);

    expect(JSON.parse((fetchStub.firstCall.args[1] as RequestInit).body as string)).to.deep.equal(times);
    sinon.assert.calledOnce(fetchStub);
  });

  it('requires a Calendar response object and preserves an empty 204 response', async () => {
    const path = '/calendars/primary/events/event';
    for (const value of [null, false, [], 'unavailable']) {
      fetchStub.resolves(Response.json(value));
      let failure: unknown;
      try { await gateway.calendar('token', 'GET', path); } catch (error) { failure = error; }
      expect(failure).to.include({ statusCode: 502, code: 'google_calendar_invalid_response' });
    }
    fetchStub.resolves(new Response(null, { status: 204 }));
    expect(await gateway.calendar('token', 'DELETE', path)).to.deep.equal({});
  });

  it('bounds binary responses before buffering and verifies stable Google identity', async () => {
    fetchStub.resolves(new Response('small', { headers: { 'content-length': '11000000' } }));
    let failure: unknown;

    try { await gateway.bytes('secret', 'drive', '/files/file'); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'google_resource_too_large');
    fetchStub.resolves(Response.json({ sub: 'stable-sub', email: 'person@example.com', email_verified: false }));

    try { await gateway.identity('secret'); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'google_identity_invalid');
    fetchStub.resolves(Response.json({ sub: 'stable-sub', email: 'person@example.com', email_verified: true, name: 'Person' }));

    expect(await gateway.identity('secret')).to.deep.equal({ sub: 'stable-sub', email: 'person@example.com', name: 'Person' });
  });

  it('carries trusted dispatch cancellation into the provider POST timeout signal', async () => {
    const controller = new AbortController();
    fetchStub.resolves(Response.json({ id: 'message' }));

    await gateway.json('secret', 'gmail', '/messages/send', {}, { raw: 'fixture' }, controller.signal);

    const signal = (fetchStub.firstCall.args[1] as RequestInit).signal;

    expect(signal?.aborted).to.equal(false);
    controller.abort();

    expect(signal?.aborted).to.equal(true);
  });

  it('revokes normally and treats only a confirmed already-invalid token as idempotent success', async () => {
    fetchStub.onFirstCall().resolves(new Response(null, { status: 200 }));
    fetchStub.onSecondCall().resolves(Response.json({ error: 'invalid_token', error_description: 'private provider detail' }, { status: 400 }));

    await gateway.revoke('refresh-token');
    await gateway.revoke('refresh-token');

    sinon.assert.calledTwice(fetchStub);

    for (const call of fetchStub.getCalls()) {
      expect(call.args[0]).to.equal('https://oauth2.googleapis.com/revoke');
      expect(call.args[1]).to.include({ method: 'POST', redirect: 'error' });
      expect(String(call.args[1].body)).to.equal('token=refresh-token');
    }
  });

  for (const errorBody of [
    { error: 'invalid_request' }, { error: 'invalid_client' }, { error: 'invalid_grant' },
    { error: 'INVALID_TOKEN' }, { error: { code: 'invalid_token' } }, ['invalid_token'], null, {},
  ]) {
    it(`preserves failure for a non-confirming revocation body ${JSON.stringify(errorBody)}`, async () => {
      fetchStub.resolves(Response.json(errorBody, { status: 400 }));

      const failure = await revokeFailure();

      expect(failure).to.have.property('code', 'google_api_error');
      expect(failure).to.have.property('statusCode', 400);
    });
  }

  for (const [status, code] of [[401, 'google_reconnect_required'], [403, 'google_permission_denied'],
  [429, 'google_rate_limited'], [500, 'google_api_error']] as const) {
    it(`preserves HTTP ${status} even when the response mentions invalid_token`, async () => {
      fetchStub.resolves(Response.json({ error: 'invalid_token', error_description: 'private detail' }, { status }));

      expect(await revokeFailure()).to.have.property('code', code);
    });
  }

  it('does not apply already-revoked handling to ordinary Google API calls', async () => {
    fetchStub.resolves(Response.json({ error: 'invalid_token' }, { status: 400 }));
    let failure: unknown;

    try { await gateway.json('private-token', 'gmail', '/messages'); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'google_api_error');
  });

  it('rejects malformed, oversized and unreadable revocation responses with fixed public errors', async () => {
    const responses = [
      new Response('private invalid JSON invalid_token', { status: 400 }),
      Response.json({ error: 'invalid_token', error_description: 'private'.repeat(1000) }, { status: 400 }),
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('private stream failure'));
          }
        }),
        { status: 400 }
      ),
    ];

    for (const response of responses) {
      fetchStub.resolves(response);

      expect(await revokeFailure()).to.have.property('code', 'google_api_error');
    }
  });

  it('cancels oversized revocation streams before buffering the whole body', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(4_097));
      },
      cancel() {
        cancelled = true;
      },
    });
    fetchStub.resolves(new Response(body, { status: 400 }));

    expect(await revokeFailure()).to.have.property('code', 'google_api_error');

    expect(cancelled).to.equal(true);
  });

  it('preserves transport failure instead of treating revocation as complete', async () => {
    fetchStub.rejects(new Error('private transport detail'));

    expect(await revokeFailure()).to.have.property('code', 'google_transport_error');
  });

  async function revokeFailure(): Promise<unknown> {
    let failure: unknown;

    try { await gateway.revoke('private-token'); } catch (error) { failure = error; }

    expect(failure).to.be.instanceOf(Error);
    expect(String(failure)).not.to.include('private');

    return failure;
  }
});
