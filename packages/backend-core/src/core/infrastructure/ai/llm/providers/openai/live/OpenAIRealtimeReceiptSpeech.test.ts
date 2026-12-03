import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import OpenAI from 'openai';
import { OpenAIRealtimeWS } from 'openai/realtime/ws';
import sinon from 'sinon';
import { synthesizeRealtimeReceipt } from './OpenAIRealtimeReceiptSpeech.js';
import { renderOpenAIReceipt } from './OpenAILiveReceiptPlayback.js';

describe('Isolated Realtime speech for committed receipts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const ws = Object.assign(new EventEmitter(), {
      socket: new EventEmitter(), send: sandbox.spy(), close: sandbox.spy()
    });
    sandbox.stub(OpenAIRealtimeWS, 'create').resolves(ws as unknown as OpenAIRealtimeWS);
    const controller = new AbortController();
    const result = synthesizeRealtimeReceipt(new OpenAI({ apiKey: 'fixture' }), 'marin', '5 tacos.', controller.signal);

    return { ws, controller, result };
  }

  it('sends only the receipt, and collects all of its audio before closing the socket', async () => {
    const { ws, result } = fixture();
    await setImmediate();
    ws.emit('session.created');
    const command = ws.send.firstCall.args[0];
    assert.equal(command.response.conversation, 'none');
    assert.deepEqual(command.response.tools, []);
    assert.deepEqual(command.response.input, [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: '5 tacos.' }] }]);
    ws.emit('response.output_audio.delta', { delta: 'AQI=' });
    ws.emit('response.output_audio.delta', { delta: 'AwQ=' });
    ws.emit('response.output_audio.done');
    ws.emit('response.done', { response: { status: 'completed' } });
    assert.deepEqual(await result, Buffer.from([1, 2, 3, 4]));
    sinon.assert.calledOnce(ws.close);
  });

  it('discards a partial stream when the audio completion event is missing', async () => {
    const { ws, result } = fixture();
    await setImmediate();
    ws.emit('response.output_audio.delta', { delta: 'AQI=' });
    ws.emit('response.done', { response: { status: 'completed' } });
    await assert.rejects(result, /Incomplete receipt audio/);
    sinon.assert.calledOnce(ws.close);
  });

  it('requires completion of the final audio part when more data follows an earlier part', async () => {
    const { ws, result } = fixture();
    await setImmediate();
    ws.emit('response.output_audio.done');
    ws.emit('response.output_audio.delta', { delta: 'AQI=' });
    const failed = assert.rejects(result, /Incomplete receipt audio/);
    ws.emit('response.done', { response: { status: 'completed' } });

    await failed;
    sinon.assert.calledOnce(ws.close);
  });

  it('rejects a malformed delta without throwing from the socket listener', async () => {
    const { ws, result } = fixture();
    await setImmediate();
    const failed = assert.rejects(result, /Invalid receipt audio delta/);
    ws.emit('response.output_audio.delta', {});

    await failed;
    sinon.assert.calledOnce(ws.close);
  });

  it('rejects a completion event missing its response', async () => {
    const { ws, result } = fixture();
    await setImmediate();
    const failed = assert.rejects(result, /Incomplete receipt audio/);
    ws.emit('response.done', {});

    await failed;
    sinon.assert.calledOnce(ws.close);
  });

  it('closes the receipt connection when the caller interrupts', async () => {
    const { ws, controller, result } = fixture();
    await setImmediate();
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    sinon.assert.calledOnce(ws.close);
  });

  it('surfaces synthesis failures before sending audio for verification', async () => {
    const fetch = sandbox.stub().rejects(new Error('Unexpected HTTP request'));
    const client = new OpenAI({ apiKey: 'fixture', fetch });
    const render = renderOpenAIReceipt(client, 'marin', () => Promise.reject(new Error('Unavailable')));

    await assert.rejects(render('5 tacos.', new AbortController().signal), { diagnostic: { stage: 'receipt_synthesis', httpStatus: undefined } });
    sinon.assert.notCalled(fetch);
  });
});
