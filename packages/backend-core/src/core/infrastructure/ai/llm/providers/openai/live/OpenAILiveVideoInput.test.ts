import assert from 'node:assert/strict';
import sharp from 'sharp';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import { liveVoiceModel } from './LiveVoiceModel.js';
import { OpenAILiveVideoInput } from './OpenAILiveVideoInput.js';

describe('OpenAI live camera input', () => {
  it('requires managed OpenAI 1.2 and honors the operator camera setting', () => {
    const config = (enabled?: boolean) => ({
      getOptionalBoolean: (name: string) => name === 'ai.speech.live.openai.videoEnabled' ? enabled : undefined,
      getOptional: () => undefined,
      getOptionalNumber: () => undefined,
      getOptionalString: () => undefined
    }) as unknown as ConfigService;
    const model = liveVoiceModel(config(), 'openai', true, true, 'gpt-live-1.2');

    assert.equal(model.id, 'openai:gpt-live-1.2');
    assert.equal(model.displayName, 'GPT-Live-1.2');
    assert.equal(model.isDefault, true);
    assert.equal(liveVoiceModel(config(false), 'openai', true, true, 'gpt-live-1.2').isDefault, true);
    assert.equal(liveVoiceModel(config(), 'azure', true, true).isDefault, undefined);
    assert.equal(model.capabilities.continuousVideo, true);
    assert.equal(model.capabilities.videoStreamFps, 30);
    assert.deepEqual(model.capabilities.delegationModes, ['client', 'responses']);

    for (const audioOnly of [
      liveVoiceModel(config(true), 'openai', true, true),
      liveVoiceModel(config(true), 'azure', true, true),
      liveVoiceModel(config(true), 'openai', true, false, 'gpt-live-1.2'),
      liveVoiceModel(config(false), 'openai', true, true, 'gpt-live-1.2')
    ]) {
      assert.ok(!audioOnly.capabilities.continuousVideo);
      assert.equal(audioOnly.capabilities.videoStreamFps, undefined);
      assert.ok(audioOnly.capabilities.continuousAudio);
    }
  });

  const jpeg = async (width: number, height: number) =>
    (await sharp({ create: { width, height, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');

  it('bounds resolution, produces even RGBA frames and drops concurrent work', async () => {
    const send = sinon.stub();
    const input = new OpenAILiveVideoInput(send, () => true);
    const image = await jpeg(801, 507);
    await Promise.all([input.append(image), input.append(image)]);

    sinon.assert.calledOnce(send);
    const frame = send.firstCall.args[0];
    assert.equal(frame.width, 640);
    assert.equal(frame.height, 404);
    assert.equal(frame.data.length, 640 * 404 * 4);
    assert.ok(frame.data[0] >= 250 && frame.data[1] < 5 && frame.data[3] === 255);
  });

  it('discards malformed or oversized input and never delivers a frame after close', async () => {
    const send = sinon.stub();
    let active = true;
    const input = new OpenAILiveVideoInput(send, () => active);
    await input.append('not an image');
    await input.append(Buffer.from([255, 216, 255, 0, 255, 217]).toString('base64'));
    await input.append(await jpeg(2048, 2048));
    const image = await jpeg(321, 241);
    const pending = input.append(image);
    active = false;
    await pending;
    await input.append(image);
    sinon.assert.notCalled(send);

    active = true;
    await input.append(image);
    sinon.assert.calledOnce(send);
  });
});
