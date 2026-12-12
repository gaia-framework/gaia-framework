import { describe, expect, it, vi } from 'vitest';
import { acceptsWebmTracks, attachmentMime, chatAttachmentIssue, recordedAudioFile } from './chatAttachments';

describe('chat attachments', () => {
  it.each([
    ['voice.mp3', 'audio/mp3', 'audio/mpeg'],
    ['voice.m4a', 'audio/x-m4a', 'audio/mp4'],
    ['voice.m4a', 'video/mp4', 'audio/mp4'],
    ['music.wav', '', 'audio/wav'],
    ['speech.ogg', 'application/ogg', 'audio/ogg'],
    ['clip.webm', 'audio/webm;codecs=opus', 'audio/webm'],
    ['clip.mp4', 'video/mp4', 'video/mp4'],
    ['doc.mp3', 'application/pdf', undefined],
    ['clip.avi', 'video/avi', undefined],
    ['music.flac', 'audio/flac', undefined],
  ])('normalizes %s with MIME %s', (name, type, expected) => {
    expect(attachmentMime(new File(['bytes'], name, { type }))).toBe(expected);
  });

  it.each([0, 640])('checks ambiguous WebM files with width %d and releases the object URL', async width => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'videoWidth', { value: width });
    const file = new File(['bytes'], 'sound.webm', { type: 'video/webm' });
    const type = attachmentMime(file);
    expect(type).toBe('audio/webm');
    vi.spyOn(document, 'createElement').mockReturnValueOnce(video);
    vi.spyOn(video, 'load').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    try {
      const pending = acceptsWebmTracks(file, type!);
      video.dispatchEvent(new Event('loadedmetadata'));
      expect(await pending).toBe(width === 0);
      expect(revoke).toHaveBeenCalledWith('blob:test');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('normalizes recorder metadata without accepting empty recordings', () => {
    expect(recordedAudioFile(new Blob(['test'], { type: 'video/webm;codecs=opus' })))
      .toMatchObject({ type: 'audio/webm', name: 'Recording.webm' });
    expect(recordedAudioFile(new Blob([], { type: 'audio/mp4' }))).toBeUndefined();
  });

  it('combines saved and new media, validates duration, and preserves the legacy file limit', () => {
    const audio = { type: 'audio/wav', data: 'AAAA', durationSeconds: 10 };
    const files = Array.from({ length: 6 }, () => audio);
    const model = { inputModalities: ['audio'], inputLimits: { maxAttachments: 7, maxAudioDurationSeconds: 10 } };
    expect(chatAttachmentIssue(files, model, false, 1)).toBeUndefined();
    expect(chatAttachmentIssue(files, model, false, 2)).toContain('7 attachments');
    expect(chatAttachmentIssue(files, { inputModalities: ['audio'] }, false)).toContain('5 files');
    expect(chatAttachmentIssue([{ ...audio, durationSeconds: 11 }], model, false)).toContain('10 seconds');
    expect(chatAttachmentIssue(files, { ...model, inputLimits: { maxAttachments: 7, maxAudioFiles: 1 } }, false)).toContain('1 audio file');
    expect(chatAttachmentIssue([], { ...model, inputLimits: { maxImages: 1 } }, false, 2)).toContain('1 image');
  });

  it('counts each full data URL against the encoded byte budget', () => {
    const files = [{ type: 'image/png', data: 'AAAA' }];
    const size = 'data:image/png;base64,AAAA'.length;
    expect(chatAttachmentIssue(files, { inputLimits: { maxInlineBytes: size } }, false)).toBeUndefined();
    expect(chatAttachmentIssue(files, { inputLimits: { maxInlineBytes: size - 1 } }, false)).toContain('upload limit');
  });

  it('requires each active modality and rejects mixed drafts in voice calls', () => {
    const files = [{ type: 'audio/mp4', data: 'x' }, { type: 'video/mp4', data: 'y' }];
    const model = { inputModalities: ['audio', 'video'] };
    expect(chatAttachmentIssue(files, undefined, false)).toContain('audio or video');
    expect(chatAttachmentIssue(files, { inputModalities: ['audio'] }, false)).toContain('read video');
    expect(chatAttachmentIssue(files, model, false)).toBeUndefined();
    expect(chatAttachmentIssue(files, model, true)).toContain('Voice mode');
    expect(chatAttachmentIssue([...files, { type: 'image/png', data: 'z'.repeat(24 * 1024 * 1024) }], model, false)).toContain('18 MiB');
  });
});
