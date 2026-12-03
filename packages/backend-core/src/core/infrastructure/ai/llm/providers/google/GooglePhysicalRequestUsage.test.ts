import { expect } from 'chai';
import sinon from 'sinon';
import { observeGooglePhysicalResponse } from './GooglePhysicalRequestUsage.js';

describe('Google physical request usage capture', () => {
  it('preserves split UTF-8 SSE bytes and uses the final cumulative hop snapshot once', async () => {
    const data = ': comment\r\nevent: message\r\ndata: {"candidates":[{"content":{"parts":[{"text":"🌎"}]}}],\r\ndata: "usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":1}}\r\n\r\n'
      + 'data: {"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":4,"thoughtsTokenCount":2,"cachedContentTokenCount":1}}\n\n';
    const bytes = new TextEncoder().encode(data);
    const settle = sinon.stub().resolves();
    const response = observeGooglePhysicalResponse(new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes)
          controller.enqueue(Uint8Array.of(byte));

        controller.close();
      }
    }), { headers: { 'content-type': 'text/event-stream' } }), settle);

    expect(await response.text()).to.equal(data);
    sinon.assert.calledOnceWithExactly(settle, { inputTokens: 3, outputTokens: 6, cachedInputTokens: 1, reasoningOutputTokens: 2 });
  });

  for (const body of ['{"candidates":[]}', 'invalid json']) {
    it(`preserves ${body.startsWith('{') ? 'missing' : 'malformed'} usage as unknown`, async () => {
      const settle = sinon.stub().resolves();

      expect(await observeGooglePhysicalResponse(new Response(body), settle).text()).to.equal(body);
      sinon.assert.calledOnceWithExactly(settle, {
        inputTokens: undefined,
        outputTokens: undefined,
        cachedInputTokens: undefined,
        reasoningOutputTokens: undefined
      });
    });
  }

  it('does not turn a truncated stream snapshot into a completed usage receipt', async () => {
    const settle = sinon.stub().resolves();
    const failure = new Error('connection interrupted');
    const response = observeGooglePhysicalResponse(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":1}}\n\n'));
        controller.error(failure);
      }
    }), { headers: { 'content-type': 'text/event-stream' } }), settle);

    await expectRejected(response.text(), failure);
    sinon.assert.notCalled(settle);
  });

  it('propagates settlement failure instead of completing the response', async () => {
    const failure = new Error('receipt persistence failed');
    const settle = sinon.stub().rejects(failure);
    const response = observeGooglePhysicalResponse(new Response('{"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}'), settle);

    await expectRejected(response.text(), failure);
    sinon.assert.calledOnce(settle);
  });
});

async function expectRejected(request: Promise<unknown>, error: unknown): Promise<void> {
  let thrown: unknown;

  try {
    await request;
  } catch (failure) {
    thrown = failure;
  }

  expect(thrown).to.equal(error);
}
