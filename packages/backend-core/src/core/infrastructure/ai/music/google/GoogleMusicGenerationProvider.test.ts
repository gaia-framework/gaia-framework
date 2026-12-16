import { expect } from 'chai';
import sinon from 'sinon';
import type { GoogleGenAI } from '@google/genai';
import { GoogleMusicGenerationProvider } from './GoogleMusicGenerationProvider.js';

const options = {
  model: 'google/lyria-4', format: 'mp3' as const, prompt: 'Instrumental jazz', signal: new AbortController().signal,
};

function provider() {
  const create = sinon.stub().resolves({
    status: 'completed', id: 'private-reference', steps: [
      { type: 'thought', content: [{ type: 'text', text: 'not displayed' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'Song text' }] },
      { type: 'model_output', content: [{ type: 'audio', data: 'QUJD', mime_type: 'audio/mpeg' }] },
    ],
  });
  const files = {
    upload: sinon.stub().resolves({ name: 'files/music', uri: 'file-ref', state: 'ACTIVE' }),
    delete: sinon.stub().resolves({}),
  };
  const client = { interactions: { create }, files } as unknown as GoogleGenAI;
  return { service: new GoogleMusicGenerationProvider('test', 80 * 1024 ** 2, 7200, client), create, files };
}

describe('Google music generation', () => {
  it('requests MP3 using the Interactions spelling, reads only model output and disables retries', async () => {
    const { service, create } = provider();
    const result = await service.generateMusic(options);
    expect(result.mimeType).to.equal('audio/mpeg');
    expect(result.songText).to.equal('Song text');
    expect(result.continuation).to.equal('private-reference');
    expect(create.firstCall.args[0]).to.deep.equal({
      model: 'lyria-4', input: options.prompt, response_format: { type: 'audio', mime_type: 'audio/mp3' },
    });
    expect(create.firstCall.args[1].maxRetries).to.equal(0);
    expect(service.getModels().map(model => model.id)).to.deep.equal(['google/lyria-4']);
  });

  it('honors lower deployment limits and disables references below the provider minimum', () => {
    const client = {} as GoogleGenAI;
    const limited = new GoogleMusicGenerationProvider('test', 1000000, 20, client);
    expect(limited.getModels()[0].capabilities).to.include({ maxReferenceBytes: 1000000, maxReferenceSeconds: 20 });
    const short = new GoogleMusicGenerationProvider('test', 1000000, 2, client);
    expect(short.getModels()[0].capabilities.audioReference).to.equal(false);
  });

  it('uses private interaction chaining on edits instead of replaying the track', async () => {
    const { service, create } = provider();
    await service.generateMusic({ ...options, format: 'wav', continuation: 'previous' });
    expect(create.firstCall.args[0]).to.deep.equal({
      model: 'lyria-4', input: options.prompt, previous_interaction_id: 'previous',
      response_format: { type: 'audio', mime_type: 'audio/wav' },
    });
  });

  it('sends small audio inline without creating a provider file', async () => {
    const { service, create, files } = provider();
    await service.generateMusic({ ...options, reference: { bytes: Buffer.from('ABC'), mimeType: 'audio/wav' } });
    sinon.assert.notCalled(files.upload);
    expect(create.firstCall.args[0].input[1]).to.deep.equal({ type: 'audio', mime_type: 'audio/wav', data: 'QUJD' });
  });

  it('cleans up large temporary audio even when the provider rejects input and hides raw errors', async () => {
    const { service, create, files } = provider();
    create.rejects(Object.assign(new Error('sensitive'), { status: 400 }));
    const reference = { bytes: new Uint8Array(13 * 1024 ** 2), mimeType: 'audio/wav' };
    const error = await service.generateMusic({ ...options, reference }).catch(reason => reason);
    expect(error.code).to.equal('music_rejected');
    expect(error.message).not.to.include('sensitive');
    expect(create.firstCall.args[0].input[1]).to.deep.equal({ type: 'audio', mime_type: 'audio/wav', uri: 'file-ref' });
    sinon.assert.calledOnceWithMatch(files.delete, { name: 'files/music' });
  });

  it('reports interrupted and empty model outputs without creating a second interaction', async () => {
    const { service, create } = provider();
    create.resolves({ status: 'completed', steps: [] });
    const error = await service.generateMusic(options).catch(reason => reason);
    expect(error.uncertain).to.equal(true);
    sinon.assert.calledOnce(create);
  });
});
