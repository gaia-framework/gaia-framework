import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { ResolvedVideoReference } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { prepareMetaAudio } from './MetaVideoAudio.js';
import { normalizeMetaClip } from './MetaVideoClip.js';
import { createMetaVideoRequest } from './MetaVideoRequest.js';

async function clip(size = '1280x720', rate = 24, seconds = 4, audio = false) {
  const { stdout } = await promisify(execFile)('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=red:s=' + size + ':r=' + rate + ':d=' + seconds,
    ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=24000:duration=' + seconds, '-c:a', 'aac'] : []),
    '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
  ], { windowsHide: true, encoding: 'buffer', timeout: 15_000 });
  return stdout;
}

function reference(mediaId: string, mimeType: string, bytes: Buffer): ResolvedVideoReference {
  return { mediaId, role: 'reference', mimeType, bytes };
}

function asBytes(url: string) {
  return Buffer.from(url.split(',')[1], 'base64');
}

describe('Muse Video 2 references', function () {
  this.timeout(30_000);
  const signal = new AbortController().signal;
  const audio = reference('sample-music', 'audio/mpeg', Buffer.from('mp3'));
  const voice = reference('sample-voice', 'audio/wav', Buffer.from('wav'));
  const invalid = { code: 'invalid_video_options' };

  it('remuxes browser Opus into Ogg without resampling and accounts for its actual byte length', async () => {
    const { stdout } = await promisify(execFile)('ffmpeg', [
      '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=48000:duration=1',
      '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
    ], { windowsHide: true, encoding: 'buffer', timeout: 15_000 });
    const browser = reference('browser', 'audio/webm', stdout);
    const request = await createMetaVideoRequest({ prompt: 'Use @Audio1.', references: [browser] }, signal);
    const url = request.reference_audios![0].audio_url;
    const output = asBytes(url);

    assert.match(url, /^data:audio\/ogg;base64,/);
    assert.equal(output.toString('ascii', 0, 4), 'OggS');
    assert.ok(output.subarray(0, 64).includes('OpusHead'));
    await assert.rejects(prepareMetaAudio([browser], output.length - 1, signal), { code: 'video_reference_limit' });
    await assert.rejects(prepareMetaAudio([browser], output.length, AbortSignal.abort()), { code: 'video_cancelled' });
    await assert.rejects(prepareMetaAudio([reference('invalid', 'audio/webm', Buffer.from('broken'))], 1024, signal), invalid);
  });

  it('sends already supported audio formats unchanged and in order', async () => {
    const types = ['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/flac'];
    const references = types.map(mime => reference(mime, mime, Buffer.from(mime)));
    const request = await createMetaVideoRequest({ prompt: 'Use @Audio5.', references }, signal);

    assert.deepEqual(request.reference_audios?.map(item => asBytes(item.audio_url).toString()), types);
  });

  it('accepts a separate previous clip plus 20 images, 5 videos and 5 audio references at the exact duration limit', async () => {
    const video = await clip('720x720', 24, 5);
    const image = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toBuffer();
    const references = [
      ...Array.from({ length: 6 }, (_, i) => reference('video-' + i, 'video/mp4', video)),
      ...Array.from({ length: 20 }, (_, i) => reference('image-' + i, 'image/png', image)),
      ...Array.from({ length: 5 }, (_, i) => reference('audio-' + i, 'audio/wav', Buffer.from('wav'))),
    ];

    const request = await createMetaVideoRequest({
      operation: 'extend', prompt: 'Continue the previous video with @Image20, @Video5 and @Audio5.', references,
    }, signal);

    assert.equal(request.ratio, '1:1');
    assert.equal(request.reference_videos?.length, 5);
    assert.equal(request.reference_images?.length, 20);
    assert.equal(request.reference_audios?.length, 5);
    assert.deepEqual(asBytes(request.previous_video!.video_url), video);
    await assert.rejects(createMetaVideoRequest({ prompt: 'Edit @Video1', operation: 'edit', references }, signal), invalid);
  });

  it('bounds the aggregate byte count before inspecting or encoding references', async () => {
    const repeated = Buffer.alloc(7 * 1024 ** 2);
    const references = Array.from({ length: 20 }, (_, i) => reference('image-' + i, 'image/png', repeated));

    await assert.rejects(createMetaVideoRequest({ prompt: 'Composite.', references }, signal), { message: /128 MiB/ });
  });

  it('preserves per-type order with interleaved images and speech', async () => {
    const image = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'blue' } }).png().toBuffer();
    const references = [voice, reference('sample-image', 'image/png', image), audio];
    const request = await createMetaVideoRequest({
      prompt: 'The robot from @Image1 says "Hello." Play @Audio2.',
      duration: 4, aspectRatio: '21:9', audioReferenceMode: 'voice', references,
    }, signal);

    assert.equal(request.duration, 4);
    assert.equal(request.ratio, '21:9');
    assert.match(request.prompt, /voice from @Audio1\.$/);
    assert.deepEqual(asBytes(request.reference_images![0].image_url), image);
    assert.deepEqual(request.reference_audios, [
      { audio_url: 'data:audio/wav;base64,d2F2' }, { audio_url: 'data:audio/mpeg;base64,bXAz' },
    ]);
    assert.doesNotMatch(JSON.stringify(request), /sample-|mediaId|file_id/);
  });

  it('copies the selected soundtrack in a final line, once, preserving a compatible edit source', async () => {
    const bytes = await clip();
    const references = [reference('source', 'video/mp4', bytes), audio];

    for (const prompt of ['Restyle @Video1.', 'Restyle @Video1.\nCopy the audio from @Audio1 as is.']) {
      const request = await createMetaVideoRequest({ operation: 'edit', prompt, audioReferenceMode: 'soundtrack', references }, signal);
      assert.equal(request.prompt, 'Restyle @Video1.\nCopy the audio from @Audio1 as is.');
      assert.deepEqual(asBytes(request.reference_videos![0].video_url), bytes);
      assert.equal(request.previous_video, undefined);
    }
    await assert.rejects(createMetaVideoRequest({
      operation: 'edit', prompt: 'Restyle.\nKeep @Video1\'s original audio unchanged.', references,
    }, signal), invalid);
  });

  it('normalizes the previous clip for the output and indexes other clips from one', async () => {
    const video = await clip('160x90', 30, 4, true);
    const other = await clip();
    const request = await createMetaVideoRequest({
      operation: 'extend',
      aspectRatio: '9:16',
      prompt: 'Continue the previous video, borrowing the camera move from @Video1.',
      references: [audio, reference('previous', 'video/mp4', video), reference('other', 'video/mp4', other)],
    }, signal);

    assert.equal(request.reference_videos?.length, 1);
    assert.deepEqual(asBytes(request.reference_videos![0].video_url), other);
    const normalized = asBytes(request.previous_video!.video_url);
    assert.notDeepEqual(normalized, video);
    const checked = await normalizeMetaClip(reference('normalized', 'video/mp4', normalized), signal);
    assert.equal(checked.ratio, '9:16');
    // Fragmented MP4 can include up to two frames of AAC encoder priming.
    assert.ok(checked.frames >= 96 && checked.frames <= 98);
    assert.equal(checked.hasAudio, true);
    assert.equal(checked.bytes, normalized);
  });

  it('rejects short, unreadable, and over-budget combinations before creating a job', async () => {
    const short = await clip('160x90', 24, 3);
    const long = await clip('720x720', 24, 16);

    for (const references of [
      [reference('short', 'video/mp4', short)],
      [reference('invalid', 'video/mp4', Buffer.from('fake clip'))],
      [reference('previous', 'video/mp4', long), reference('reference', 'video/mp4', long)],
    ]) {
      await assert.rejects(createMetaVideoRequest({ operation: 'extend', prompt: 'Continue.', references }, signal), invalid);
    }
  });

  it('refuses unresolvable or mistyped tags, incompatible audio modes and unsupported references', async () => {
    for (const prompt of ['@Image1', '@Video1', '@Audio0', '@audio1', '@Audio2']) {
      await assert.rejects(createMetaVideoRequest({ prompt, references: [voice] }, signal), invalid);
    }

    const prompt = 'Test';
    await assert.rejects(createMetaVideoRequest({ prompt, audioReferenceMode: 'voice', references: [] }, signal), invalid);
    await assert.rejects(createMetaVideoRequest({ prompt, operation: 'edit', references: [voice] }, signal), invalid);
    await assert.rejects(createMetaVideoRequest({ prompt, references: Array(6).fill(voice) }, signal), invalid);
    const wrong = reference('wrong', 'application/pdf', Buffer.from('invalid'));
    await assert.rejects(createMetaVideoRequest({ prompt, references: [wrong] }, signal), invalid);
    const inaccessible: ResolvedVideoReference = { mediaId: 'remote', role: 'reference', mimeType: 'audio/mpeg', duration: 4, deliveryUrl: 'https://private.example' };
    await assert.rejects(createMetaVideoRequest({ prompt, references: [inaccessible] }, signal), invalid);
  });

  it('prevents explicit prompt-based soundtrack copying when continuing a clip', async () => {
    const previous = reference('previous', 'video/mp4', Buffer.from('never read'));

    for (const line of ['Copy the audio from @Audio1 as is.', 'Use @Audio1 as the unaltered soundtrack.', 'Preserve the audio from @Audio1 unchanged.']) {
      await assert.rejects(createMetaVideoRequest({
        operation: 'extend', prompt: 'Continue.\n' + line, references: [previous, audio],
      }, signal), { message: /Audio copying is unavailable/ });
    }
  });
});
