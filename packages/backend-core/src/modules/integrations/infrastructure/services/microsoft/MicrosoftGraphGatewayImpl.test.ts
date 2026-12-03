import { expect } from 'chai';
import sinon from 'sinon';
import https from 'node:https';
import { ClientRequest, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import {
  MicrosoftGraphGatewayImpl,
  graphUrl,
  publicAddress,
  publicDownload,
} from './MicrosoftGraphGatewayImpl.js';

describe('MicrosoftGraphGatewayImpl', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => {
    sandbox.restore();
    syncBuiltinESMExports();
  });
  it('rejects cross-origin, credentialed and unsupported Graph paging URLs before attaching a token', () => {
    for (const url of [
      'https://evil.example/v1.0/me/messages',
      'http://graph.microsoft.com/v1.0/me/messages',
      'https://user:pass@graph.microsoft.com/v1.0/me/messages',
      'https://graph.microsoft.com/v1.0/users/other/messages',
      'https://graph.microsoft.com/beta/me/messages',
      '//evil.example/path',
    ])
      expect(() => graphUrl(url)).to.throw('Invalid Microsoft resource URL');

    expect(graphUrl('/me/messages').href).to.equal('https://graph.microsoft.com/v1.0/me/messages');
  });
  it('preserves Microsoft 202 acceptance without claiming delivery or retrying', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(null, { status: 202 }));

    expect(
      await new MicrosoftGraphGatewayImpl().request('secret', 'POST', '/me/sendMail', {
        message: {},
      }),
    ).to.deep.equal({ accepted: true, httpStatus: 202 });

    expect(fetch.callCount).to.equal(1);
    expect(fetch.firstCall.args[1]).to.include({ redirect: 'error' });
  });
  it('signals malformed collection data to availability callers and retains usable rows', async () => {
    sandbox.stub(globalThis, 'fetch').resolves(Response.json({ value: [null, { id: 'busy' }] }));
    const incomplete = sandbox.spy();
    const rows = await new MicrosoftGraphGatewayImpl().listAll('secret', '/me/calendars', undefined, incomplete);
    expect(rows).to.deep.equal([{ id: 'busy' }]);
    expect(incomplete.calledOnce).to.equal(true);
  });
  it('does not send a token to a malicious continuation URL', async () => {
    const fetch = sandbox
      .stub(globalThis, 'fetch')
      .resolves(
        Response.json({ value: [], '@odata.nextLink': 'https://evil.example/v1.0/me/calendars' }),
      );

    await rejected(() => new MicrosoftGraphGatewayImpl().listAll('secret', '/me/calendars'));

    expect(fetch.callCount).to.equal(1);
  });
  it('rejects same-origin continuation into another collection before forwarding a token', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch');

    for (const nextLink of [
      'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=opaque',
      'https://graph.microsoft.com/v1.0/me/calendars/other/calendarView?$skiptoken=opaque',
    ]) {
      fetch.resetHistory();
      fetch.resolves(Response.json({ value: [], '@odata.nextLink': nextLink }));

      await rejected(() => new MicrosoftGraphGatewayImpl().listAll('secret', '/me/calendars/calendar/calendarView?$top=50'));

      expect(fetch.calledOnce).to.equal(true);
    }
  });

  it('preserves the complete opaque Graph next link without rewriting its query', async () => {
    const nextLink = 'https://graph.microsoft.com/v1.0/me/calendars/calendar/events?$skiptoken=A%2BB%3D%3D&$top=50&custom=opaque%26v%3D1';
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ value: [{ id: 'first' }], '@odata.nextLink': nextLink }));
    fetch.onSecondCall().resolves(Response.json({ value: [{ id: 'second' }] }));

    expect(await new MicrosoftGraphGatewayImpl().listAll('secret', '/me/calendars/calendar/events?$select=id&$top=50'))
      .to.deep.equal([{ id: 'first' }, { id: 'second' }]);

    expect(String(fetch.secondCall.args[0])).to.equal(nextLink);
  });

  it('does not request another page after cancellation during the first response', async () => {
    const controller = new AbortController();
    const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async () => {
      controller.abort();

      return Response.json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendars?$skiptoken=opaque' });
    });

    const failure = await new MicrosoftGraphGatewayImpl().listAll('secret', '/me/calendars', controller.signal)
      .catch((error: unknown) => error);

    expect(failure).to.equal(controller.signal.reason);
    expect(fetch.calledOnce).to.equal(true);
  });

  it('rejects a final page that exceeds the total collection bound', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({
      value: Array.from({ length: 490 }, (_, id) => ({ id })),
      '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendars?$skiptoken=next',
    }));
    fetch.onSecondCall().resolves(Response.json({
      value: Array.from({ length: 11 }, (_, id) => ({ id: 490 + id })),
    }));

    const result = await new MicrosoftGraphGatewayImpl().listAll('secret', '/me/calendars')
      .catch((error: unknown) => error);

    expect(result).to.have.property('code', 'microsoft_collection_too_large');
    expect(fetch.callCount).to.equal(2);
  });

  it('rejects malformed content redirects without throwing out of the HTTP callback', async () => {
    const request = sandbox.createStubInstance(ClientRequest);
    const send = sandbox.stub(https, 'request').returns(request);
    syncBuiltinESMExports();

    const download = publicDownload(new URL('https://content.example/file'))
      .catch((error: unknown) => error);
    const response = new IncomingMessage(new Socket());
    response.statusCode = 302;
    response.headers.location = 'https://[invalid';
    const onResponse = send.firstCall.lastArg as (response: IncomingMessage) => void;

    expect(() => onResponse(response)).not.to.throw();
    response.push(null);

    expect(await download).to.have.property('code', 'microsoft_invalid_url');
    expect(send.calledOnce).to.equal(true);
  });
  it('rejects private content redirects before any token-free content connection', async () => {
    const fetch = sandbox
      .stub(globalThis, 'fetch')
      .resolves(
        new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/secret' } }),
      );

    await rejected(() =>
      new MicrosoftGraphGatewayImpl().download('secret', '/me/drive/items/file/content'),
    );

    expect(fetch.callCount).to.equal(1);
    expect(fetch.firstCall.args[1]).to.include({ redirect: 'manual' });
  });
  it('blocks private, loopback, mapped, metadata and reserved IP destinations', async () => {
    for (const address of [
      '127.0.0.1',
      '10.1.1.1',
      '172.16.1.1',
      '192.168.0.1',
      '169.254.169.254',
      '::1',
      '::ffff:127.0.0.1',
      'fe80::1',
      'fc00::1',
      '0.0.0.0',
      '224.0.0.1',
    ])
      expect(publicAddress(address), address).to.equal(false);

    expect(publicAddress('8.8.8.8')).to.equal(true);

    for (const url of [
      'https://[::1]/file',
      'http://example.com/file',
      'https://example.com:8443/file',
      'https://user:secret@example.com/file',
    ])
      await rejected(() => publicDownload(new URL(url)));
  });
  it('bounds response bytes before JSON parsing', async () => {
    sandbox
      .stub(globalThis, 'fetch')
      .resolves(new Response('body', { headers: { 'content-length': String(11 * 1024 * 1024) } }));

    await rejected(() => new MicrosoftGraphGatewayImpl().request('secret', 'GET', '/me/messages'));
  });
  it('distinguishes definitive provider rejections and retains bounded Retry-After', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch');

    for (const [index, status] of [403, 404, 412, 429].entries()) {
      fetch
        .onCall(index)
        .resolves(new Response(null, { status, headers: { 'Retry-After': '45' } }));
      let error: unknown;

      try {
        await new MicrosoftGraphGatewayImpl().request('secret', 'POST', '/me/sendMail', {});
      } catch (caught) {
        error = caught;
      }

      expect(error)
        .to.be.instanceOf(ExternalProviderRejection)
        .and.have.property('statusCode', status);
      expect(error).to.have.property('retryAfterSeconds', 45);
    }

    expect(fetch.callCount).to.equal(4);
  });
});

async function rejected(action: () => Promise<unknown>): Promise<void> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.be.instanceOf(Error);
}
