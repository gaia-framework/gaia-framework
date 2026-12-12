import { strict as assert } from 'node:assert';
import { writeFile } from 'node:fs/promises';
import type { ConfigService } from '@gaia-framework/config';
import type { ResponseInput } from 'openai/resources/responses/responses.js';
import type { LLMResponseOptions } from '../../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { pcmToWav } from '../../../../../services/audio/TranscriptionWav.js';
import { prepareChatAudio } from './OpenAIAudioReview.js';
import { OpenAIConversationMedia } from './OpenAIConversationMedia.js';

const config = {
  getOptionalNumber: (key: string) => key.endsWith('audioSegmentSeconds') ? 1 : 3,
} as ConfigService;

const recording = { type: 'audio', mediaId: 'clip' } as const;

function setup(seconds = 2) {
  const bytes = pcmToWav(Buffer.alloc(48_000 * seconds));
  const options = {
    model: 'openai/gpt-6.3-astra', userId: 'owner',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'What changes?' }, { ...recording }] }],
  } as LLMResponseOptions;
  const staged: string[] = [];
  const storage: Pick<ContentMediaService, 'stageChatMedia'> = {
    async stageChatMedia(id, user, kind, path) {
      assert.equal(user, 'owner');
      assert.equal(kind, 'audio');
      staged.push(id);
      await writeFile(path, bytes);
      return { mimeType: 'audio/wav', size: bytes.length };
    },
  };
  return { options, storage: storage as ContentMediaService, staged };
}

describe('Astra audio and video review boundaries', function () {
  this.timeout(30_000);

  it('validates decoded duration before paid requests', async () => {
    const { options, storage } = setup(4);
    let calls = 0;
    await assert.rejects(prepareChatAudio(options, storage, config, async () => {
      calls++;
      return 'unexpected';
    }), { statusCode: 413 });
    assert.equal(calls, 0);
  });

  it('only submits the requested audio interval, even if the original is in history', async () => {
    const { options, storage, staged } = setup();
    const audioUnderstanding = { review: 'range' as const, startSeconds: 0.25, endSeconds: 0.75 };
    options.messages.unshift({ role: 'user', content: [{ ...recording }] });
    const messages = await prepareChatAudio({ ...options, audioUnderstanding }, storage, config, async () => assert.fail());
    assert.deepEqual(staged, ['clip']);
    assert.equal(messages[0].content[0].type, 'text');
    const audio = messages[1].content.at(-1);
    assert.ok(audio?.type === 'audio' && typeof audio.url === 'string' && audio.url.startsWith('data:audio/mpeg;base64,'));
    assert.deepEqual(options.messages[1].content.at(-1), recording);
  });

  it('analyzes consecutive sections, including the short tail, without retaining audio in the final request', async () => {
    const { options, storage } = setup(2.5);
    const offsets: number[][] = [];
    const output = await prepareChatAudio(options, storage, config, async (url, start, end, question) => {
      assert.ok(url.startsWith('data:audio/mpeg;base64,'));
      assert.equal(question, 'What changes?');
      offsets.push([start, end]);
      return 'section ' + offsets.length;
    });
    assert.deepEqual(offsets, [[0, 1], [1, 2], [2, 2.5]]);
    assert.ok(output[0].content.every(item => item.type === 'text'));
    assert.match(JSON.stringify(output), /section 3/);
  });

  it('omits oversized hosted history and rejects the same video on a new turn', () => {
    const media = new OpenAIConversationMedia('owner', undefined, 'server', 3600, 100);
    const previous = { role: 'user', content: [{ type: 'video', mediaId: 'oversized', sourceBytes: 101 }] } as const;
    const input: ResponseInput = [{ role: 'user', content: [] }];
    const message = { ...previous, content: [...previous.content] };
    media.attach([message, { role: 'user', content: [] }], input);
    assert.match(JSON.stringify(input), /exceeds the hosted file limit/);
    assert.doesNotMatch(JSON.stringify(input), /oversized|video_reference/);
    assert.throws(() => media.attach([message], input));
  });
});
