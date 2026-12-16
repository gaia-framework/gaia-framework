import { strict as assert } from 'node:assert';
import type { Message } from '../../models/messages/Message.js';
import { assertAttachmentLimits, assertRecordingSupport, hasRecording, projectMediaHistory } from './ChatMediaInputPolicy.js';

describe('chat media input policy', () => {
  it('fails closed on unadvertised audio or video, including mixed attachments', () => {
    const content = [{ type: 'audio' as const, mediaId: 'private-audio' },
      { type: 'video' as const, mediaId: 'private-video' }];
    const message: Message = { role: 'user', content };

    for (const modalities of [undefined, [], ['text'], ['video'], ['audio']]) {
      assert.throws(() => assertRecordingSupport(message, modalities), { code: 'unsupported_media_input' });
      const [projected] = projectMediaHistory([message], modalities);
      assertRecordingSupport(projected, modalities);
      for (const item of content) {
        assert.equal(JSON.stringify(projected).includes(item.mediaId), !!modalities?.includes(item.type));
      }
    }

    const supported = ['text', 'audio', 'video'];
    assertRecordingSupport(message, supported);
    assert.deepEqual(projectMediaHistory([message], supported), [message]);
  });

  it('omits historical images for text-only models without modifying the transcript or assuming undeclared image support is absent', () => {
    const image = { type: 'image' as const, mediaId: 'old-photo' };
    const caption = { type: 'text' as const, text: 'What color was the door?' };
    const history: Message[] = [{ role: 'user', content: [image, caption] }];
    const [projected] = projectMediaHistory(history, ['text']);
    assert.match(JSON.stringify(projected.content[0]), /cannot inspect it directly/);
    assert.doesNotMatch(JSON.stringify(projected), /old-photo/);
    assert.equal(projected.content[1], caption);
    assert.equal(history[0].content[0], image);
    assert.deepEqual(projectMediaHistory(history, ['text', 'image']), history);
    assert.deepEqual(projectMediaHistory(history, undefined), history);
  });

  it('reserves image slots for the trigger before selecting the newest historical images', () => {
    const images = ['old', 'recent', 'current'].map(mediaId => ({ type: 'image' as const, mediaId }));
    const history: Message[] = [{ role: 'user', content: images.slice(0, 2) }];
    const trigger = { content: [images[2]] };
    const [projected] = projectMediaHistory(history, ['image'], { maxImages: 2 }, trigger);
    assert.match(JSON.stringify(projected.content[0]), /attachment limit/);
    assert.equal(projected.content[1], images[1]);
    assert.equal(trigger.content[0], images[2]);
  });

  it('counts new saved references and inline files together, allowing exact count and byte boundaries', () => {
    const url = 'data:image/png;base64,AAAA';
    const message = { content: [
      { type: 'image' as const, url },
      { type: 'audio' as const, mediaId: 'recording' },
      { type: 'video' as const, mediaId: 'movie' },
      { type: 'text' as const, text: 'Compare' },
    ] };
    assertAttachmentLimits(message);
    assertAttachmentLimits(message, { maxAttachments: 3, maxInlineBytes: url.length, maxVideos: 1 });

    for (const limits of [{ maxAttachments: 2 }, { maxInlineBytes: url.length - 1 },
      { maxVideos: 1 }, { maxImages: 1 }, { maxAudioFiles: 1 }]) {
      const input = 'maxAttachments' in limits || 'maxInlineBytes' in limits
        ? message : { content: [...message.content, ...message.content] };
      assert.throws(() => assertAttachmentLimits(input, limits), { code: 'media_input_too_large' });
    }
  });

  it('reserves space for fresh clips and restores the full unchanged history on a later model', () => {
    const clips = Array.from({ length: 6 }, (_, index) => ({ type: 'video' as const, mediaId: String(index) }));
    const history: Message[] = [
      { role: 'user', content: clips.slice(0, 3) },
      { role: 'assistant', content: [{ type: 'text', text: 'First findings' }] },
      { role: 'user', content: clips.slice(3) },
    ];
    const current = { content: clips.map(clip => ({ ...clip, mediaId: 'new-' + clip.mediaId })) };
    const projected = projectMediaHistory(history, ['video'], { maxVideos: 10 }, current);
    assert.deepEqual(projected[0].content.map(part => part.type), ['text', 'text', 'video']);
    assert.match(JSON.stringify(projected[0].content[0]), /attachment limit/);
    assert.equal(projected[1], history[1]);
    assert.deepEqual(projected[2], history[2]);
    assert.deepEqual(history[0].content, clips.slice(0, 3));
    assert.deepEqual(projectMediaHistory(history, ['video']), history);
  });

  it('preserves the report and resolves the canonical clip again when switching back', () => {
    const history: Message[] = [
      {
        role: 'user',
        content: [
          { type: 'video', mediaId: 'private-clip-id' },
          { type: 'audio', mediaId: 'private-audio-id' },
          { type: 'text', text: 'What changed?' },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'The background changed from red to blue.' }] },
    ];
    const text = projectMediaHistory(history, undefined);
    const projected = JSON.stringify(text[0].content);

    assert.equal(text.some(hasRecording), false);
    assert.doesNotMatch(JSON.stringify(text), /private-clip-id|private-audio-id/);
    assert.match(projected, /cannot inspect the clip/);
    assert.match(projected, /Earlier replies may come from a video-capable model/);
    assert.match(projected, /Earlier replies may come from an audio-capable model/);
    assert.equal(text[1], history[1]);
    assert.equal(text[0].content.length, 3);
    assert.match(JSON.stringify(text[0].content), /What changed\?/);
    assert.equal(projectMediaHistory(history, ['video'])[0].content[0], history[0].content[0]);
  });
});
