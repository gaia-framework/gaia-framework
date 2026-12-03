import { expect } from 'chai';
import sinon from 'sinon';
import { awaitOmniFile, downloadOmniVideo } from './OmniVideoDelivery.js';

async function failure(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;

    return undefined;
  } catch (error) {
    return error;
  }
}

const uri = 'https://generativelanguage.googleapis.com/v1beta/files/test-video:download?alt=media';

describe('Omni file delivery', () => {
  it('enforces a lower storage ceiling on file metadata and streamed downloads', async () => {
    const signal = new AbortController().signal;
    const read = sinon.stub().resolves({ state: 'ACTIVE', sizeBytes: '4' });
    expect(await failure(awaitOmniFile(read, uri, signal, undefined, 3))).to.include({
      code: 'video_delivery_failed',
    });

    const transport = sinon.stub().resolves(new Response(new Uint8Array(4)));
    expect(await failure(downloadOmniVideo(uri, 'key', signal, transport, 3))).to.include({
      code: 'video_invalid_output',
    });
    expect(transport.calledOnce).to.equal(true);
  });

  it('polls processing files until active with the same cancellation signal', async () => {
    const read = sinon
      .stub()
      .onFirstCall()
      .resolves({ state: 'PROCESSING' })
      .onSecondCall()
      .resolves({ state: 'ACTIVE', mimeType: 'video/mp4' });
    const wait = sinon.stub().resolves();
    const signal = new AbortController().signal;

    await awaitOmniFile(read, uri, signal, wait);

    expect(read.callCount).to.equal(2);
    expect(read.firstCall.args).to.deep.equal(['files/test-video', signal]);
    expect(wait.calledOnceWithExactly(signal)).to.equal(true);
    expect(await failure(awaitOmniFile(async () => ({ state: 'FAILED' }), uri, signal))).to.include(
      { code: 'video_delivery_failed' },
    );
  });

  it('stops polling on cancellation and rejects oversized/incorrect file metadata', async () => {
    const cancellation = new AbortController();
    const read = sinon.stub().resolves({ state: 'PROCESSING' });

    expect(
      await failure(
        awaitOmniFile(read, uri, cancellation.signal, async () => cancellation.abort()),
      ),
    ).to.be.instanceOf(Error);
    expect(read.calledOnce).to.equal(true);

    for (const file of [
      { state: 'ACTIVE', mimeType: 'image/png' },
      { state: 'ACTIVE', sizeBytes: String(65 * 1024 * 1024) },
    ]) {
      expect(
        await failure(awaitOmniFile(async () => file, uri, new AbortController().signal)),
      ).to.include({ code: 'video_delivery_failed' });
    }
  });

  it('attaches only Google credentials to Google API hosts and strips them on allowed redirects', async () => {
    const transport = sinon
      .stub()
      .onFirstCall()
      .resolves(
        new Response(null, {
          status: 302,
          headers: { location: 'https://storage.googleapis.com/fixture.mp4' },
        }),
      )
      .onSecondCall()
      .resolves(new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } }));

    expect([
      ...(await downloadOmniVideo(
        uri,
        'google-fixture-key',
        new AbortController().signal,
        transport,
      )),
    ]).to.deep.equal([1]);
    expect(transport.firstCall.args[1].headers).to.deep.equal({
      'x-goog-api-key': 'google-fixture-key',
    });
    expect(transport.secondCall.args[1].headers).to.deep.equal({});
    expect(transport.secondCall.args[1].redirect).to.equal('manual');
  });

  it('never follows an untrusted redirect, retries downloads, or accepts HTML/oversized bodies', async () => {
    const signal = new AbortController().signal;

    for (const response of [
      new Response(null, { status: 302, headers: { location: 'https://evil.test/video' } }),
      new Response('error', { headers: { 'Content-Type': 'text/html' } }),
      new Response('large', { headers: { 'Content-Length': String(65 * 1024 * 1024) } }),
      new Response(null, { status: 403 }),
    ]) {
      const transport = sinon.stub().resolves(response);

      expect(await failure(downloadOmniVideo(uri, 'key', signal, transport))).to.be.instanceOf(
        Error,
      );
      expect(transport.calledOnce).to.equal(true);
    }
  });
});
