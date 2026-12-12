import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ResponseVideoReadCall } from 'openai/resources/responses/responses';
import type { ResponseInput } from 'openai/resources/responses/responses.js';
import { OpenAIConversationMedia } from './OpenAIConversationMedia.js';
import { toOpenAIResponsesInputItems } from './OpenAIResponsesCheckpointCodec.js';
import sharp from 'sharp';
import { OpenAIVideoReader } from './OpenAIVideoReader.js';

const sample: ResponseVideoReadCall = {
  id: 'read',
  type: 'video_read_call',
  status: 'completed',
  execution: 'client',
  video_id: 'source',
  call_id: 'call',
  start_seconds: 0.5,
  end_seconds: 1.5,
  modalities: ['frames', 'audio'],
  frames: {
    fps: 2,
    crop: { x: 80, y: 0, width: 80, height: 96 },
    size: { width: 41, height: 31 },
  },
};

async function fixture(audio: boolean): Promise<Buffer> {
  const { stdout } = await promisify(execFile)('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'color=c=red:s=160x96:r=12:d=3,drawbox=x=80:y=0:w=80:h=96:c=blue:t=fill',
    ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=24000:duration=3', '-c:a', 'aac'] : []),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
  ], { windowsHide: true, encoding: 'buffer', timeout: 15_000 });
  return stdout;
}

function data(url: string): Buffer {
  return Buffer.from(url.split(',')[1], 'base64');
}

describe('OpenAI client video reads', function () {
  this.timeout(30_000);
  let talking: OpenAIVideoReader;
  let silent: OpenAIVideoReader;
  let source: Buffer;

  before(async () => {
    source = await fixture(false);
    silent = new OpenAIVideoReader(source);
    talking = new OpenAIVideoReader(await fixture(true));
  });

  it('bounds fractional selections and samples the last frame in a full review', async () => {
    const overview = await silent.overview(false);
    assert.equal(overview.frames[0].timestamp_seconds, 0);
    assert.ok(overview.frames.at(-1)!.timestamp_seconds > 2.9);

    const bounded = await talking.clip(0.25, 1.25);
    const info = await bounded.metadata();
    assert.equal(info.has_audio, true);
    assert.ok(Math.abs(info.duration_seconds - 1) < 0.1);
    await assert.rejects(silent.clip(0.1, 0.11), /longer interval/);
    await assert.rejects(silent.clip(1, 4), /inside the video/);
  });

  it('adds range samples to the video turn without replacing a later coordination turn or saved content', async () => {
    const media = new OpenAIConversationMedia('tester');
    const input: ResponseInput = [{ role: 'user', content: [] }, { role: 'user', content: 'Follow-up observation' }];
    media.attach([{ role: 'user', content: [{ type: 'video', mediaId: 'clip', url: source }] }], input);
    await media.prepareReview(input, { review: 'range', startSeconds: 1.25, endSeconds: 2.5 });
    const projected = media.projectReview(input);

    assert.match(JSON.stringify(projected[0]), /Review only 1\.25\u20132\.5s\./);
    assert.match(JSON.stringify(projected[0]), /1.250 s/);
    assert.match(JSON.stringify(projected[0]), /input_image/);
    assert.equal(projected[1], input[1]);
    assert.doesNotMatch(JSON.stringify(input), /input_image/);
  });

  it('normalizes repeating frame rates on replay and excludes temporary hosted calls', () => {
    const result = toOpenAIResponsesInputItems([
      { ...sample, frames: { fps: 1 / 300 } },
      { ...sample, execution: 'server', file_id: 'file-temporary' },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].type === 'video_read_call' && result[0].frames?.fps, 0.003333333333);
  });

  it('reports display metadata and detects the presence of a soundtrack', async () => {
    assert.deepEqual(await silent.metadata(), {
      duration_seconds: 3, width: 160, height: 96, source_fps: 12, has_audio: false,
    });
    assert.equal((await talking.metadata()).has_audio, true);
  });

  it('crops before resizing, samples on the requested clock and returns a finite mono WAV', async () => {
    const { frames, audio } = await talking.read(sample);

    assert.deepEqual(frames?.map(frame => frame.timestamp_seconds), [0.5, 1]);
    assert.match(frames![0].image_url, /^data:image\/jpeg;base64,/);
    const { data: pixels, info } = await sharp(data(frames![0].image_url)).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 41);
    assert.equal(info.height, 31);
    assert(pixels[2] > 230 && pixels[0] < 25, 'only the blue right half should be visible');

    assert.equal(audio?.start_seconds, 0.5);
    assert.match(audio!.audio_url, /^data:audio\/wav;base64,/);
    const wav = data(audio!.audio_url);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 24_000);
    assert.equal(wav.readUInt32LE(40), 48_000);
  });

  it('caps reads at source duration, omits missing audio and supports audio-only reads', async () => {
    const result = await silent.read({ ...sample, start_seconds: 2.25, end_seconds: 30, frames: { fps: 4 } });
    assert.equal(result.audio, undefined);
    assert.deepEqual(result.frames?.map(frame => frame.timestamp_seconds), [2.25, 2.5, 2.75]);

    const audioCall: ResponseVideoReadCall = { ...sample, modalities: ['audio'] };
    assert.equal((await talking.read(audioCall)).frames, undefined);
    await assert.rejects(silent.read(audioCall), /no audio track/);
    await assert.rejects(talking.read({ ...audioCall, end_seconds: 0.506 }), /12.5 ms/);
  });

  it('rejects unbounded intervals, excessive frame counts and invalid filters', async () => {
    const framesOnly: ResponseVideoReadCall = { ...sample, modalities: ['frames'] };
    await assert.rejects(silent.read({ ...framesOnly, start_seconds: -1 }), /valid start/);
    await assert.rejects(silent.read({ ...framesOnly, end_seconds: Infinity }), /valid start/);
    await assert.rejects(silent.read({ ...framesOnly, frames: { fps: NaN } }), /frame rate/);
    await assert.rejects(silent.read({
      ...framesOnly, frames: { fps: 120 }, start_seconds: 0, end_seconds: 3,
    }), /shorter interval/);
    await assert.rejects(silent.read({
      ...framesOnly, frames: { fps: 1, crop: { x: 100, y: 0, width: 100, height: 96 } },
    }), /crop/);
    await assert.rejects(silent.read({
      ...framesOnly, frames: { fps: 1, size: { width: 20000, height: 5 } },
    }), /dimensions/);
  });

  it('propagates cancellation on cached and uncached reads and hides native errors', async () => {
    const signal = AbortSignal.abort();
    await assert.rejects(silent.metadata(signal), { name: 'AbortError' });
    await assert.rejects(new OpenAIVideoReader(source).read(sample, signal), { name: 'AbortError' });
    await assert.rejects(new OpenAIVideoReader(Buffer.from('#EXTM3U\nhttps://example.invalid')).metadata(), /readable MP4/);
    await assert.rejects(new OpenAIVideoReader(source.subarray(0, 128)).metadata(), error => {
      assert(error instanceof Error);
      assert.match(error.message, /MP4/);
      assert.doesNotMatch(error.message, /ffprobe|source\.mp4|[\\/]/);
      return true;
    });
  });
});
