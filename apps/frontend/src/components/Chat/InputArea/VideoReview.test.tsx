import type { LLMInfo } from '@gaia-framework/browser-sdk';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MediaService } from '../../../services/MediaService';
import type { Base64File } from '../../../types';
import { ProcessingSetting, prepareAttachments, recordingUploadError, rangeIssue, useVideoReview, VideoReview } from './VideoReview';

const policy: NonNullable<LLMInfo['videoUnderstanding']> = {
  allowedExecutionModes: ['client', 'server'],
  defaultExecutionMode: 'client',
  reviewModes: ['auto', 'full', 'range'],
  hostedFileExpirySeconds: 7200,
};
const model: LLMInfo = {
  id: 'test/video', type: 'llm', displayName: 'Video', provider: 'test', providerModel: 'video',
  inputModalities: ['text', 'video'], videoUnderstanding: policy,
};
const clip: Base64File = { type: 'video/mp4', data: 'YQ==', durationSeconds: 9 };
const image: Base64File = { type: 'image/png', data: 'Yg==' };

type Props = { model: LLMInfo; files: Base64File[]; history?: boolean; owner?: string; busy?: boolean };

function Composer({ model, files, history = false, owner = 'alice', busy = false }: Readonly<Props>) {
  const { controls, issue, options } = useVideoReview(model, files, history, owner);
  if (!controls) return null;

  return <>
    <ProcessingSetting controls={controls} busy={busy} />
    <VideoReview controls={controls} busy={busy} />
    {issue && <p role="alert">{issue}</p>}
    <output aria-label="Video request">{JSON.stringify(options)}</output>
  </>;
}

const request = () => JSON.parse(screen.getByLabelText('Video request').textContent!);
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('video analysis in the chat composer', () => {
  it('distinguishes invalid recordings from resumable interruptions', () => {
    expect(recordingUploadError({ status: 413, code: 'audio_duration_exceeded' })).toContain('duration limit');
    expect(recordingUploadError({ status: 413 })).toContain('too large');
    expect(recordingUploadError({ status: 415 })).toContain('format');
    expect(recordingUploadError(new TypeError('Network error'))).toContain('resume');
  });

  it('requires an advertised processing mode and a video in the draft or history', () => {
    const { container, rerender } = render(<Composer model={model} files={[image]} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<Composer model={{ ...model, videoUnderstanding: undefined }} files={[clip]} />);
    expect(container).toBeEmptyDOMElement();

    const unavailable = { ...policy, allowedExecutionModes: [] };
    rerender(<Composer model={{ ...model, videoUnderstanding: unavailable }} files={[]} history />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a single hosted route and its expiry without offering unsupported choices', () => {
    const hosted: LLMInfo = {
      ...model,
      videoUnderstanding: {
        allowedExecutionModes: ['server'], defaultExecutionMode: 'server',
        hostedFileExpirySeconds: 900, reviewModes: ['auto'],
      },
    };
    render(<Composer model={hosted} files={[clip]} />);

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText(/temporary copies for 900 seconds/i)).toBeVisible();
    expect(request()).toEqual({ execution: 'server', review: 'auto' });
  });

  it('explains the extra review only when advertised and using hosted video', () => {
    const separate: LLMInfo = {
      ...model, videoUnderstanding: { ...policy, hostedToolStrategy: 'separate_review' },
    };
    const { rerender } = render(<Composer model={separate} files={[clip]} />);
    const hint = /separate video review can take longer and cost more/i;

    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    change('Video processing', 'server');
    expect(screen.getByText(hint)).toBeVisible();
    rerender(<Composer model={model} files={[clip]} />);
    expect(screen.getByLabelText('Video processing')).toHaveValue('server');
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
  });

  it('keeps processing preferences scoped to the model and account, including follow-ups', () => {
    const { rerender } = render(<Composer model={model} files={[clip]} />);
    expect(screen.getByText(/sampled frames and requested audio/i)).toBeVisible();
    expect(request()).toEqual({ execution: 'client', review: 'auto' });

    change('Video processing', 'server');
    rerender(<Composer model={{ ...model, id: 'test/other' }} files={[]} history />);
    expect(screen.getByLabelText('Video processing')).toHaveValue('client');

    rerender(<Composer model={model} files={[]} history owner="bob" />);
    expect(screen.getByLabelText('Video processing')).toHaveValue('client');

    rerender(<Composer model={model} files={[]} history />);
    expect(screen.getByText(/2 hours, including earlier videos/i)).toBeVisible();
    expect(screen.queryByLabelText('Video review')).not.toBeInTheDocument();
    expect(request()).toEqual({ execution: 'server', review: 'auto' });

    const restricted: LLMInfo = { ...model, videoUnderstanding: { ...policy, allowedExecutionModes: ['client'] } };
    rerender(<Composer model={restricted} files={[]} history />);
    expect(screen.queryByLabelText('Video processing')).not.toBeInTheDocument();
    expect(request()).toEqual({ execution: 'client', review: 'auto' });
  });

  it('pins an explicit mode when the backend can recall a video outside the loaded history', () => {
    const hostedDefault: LLMInfo = {
      ...model,
      videoUnderstanding: { ...policy, defaultExecutionMode: 'server' },
    };
    const { result, rerender } = renderHook(
      ({ selected, owner }: { selected: LLMInfo; owner: string }) => useVideoReview(selected, [], false, owner),
      { initialProps: { selected: hostedDefault, owner: 'alice' } },
    );

    expect(result.current.options).toBeUndefined();
    act(() => result.current.settings!.setExecution('client'));
    expect(result.current.options).toEqual({ execution: 'client', review: 'auto' });
    expect(result.current.controls).toBeUndefined();

    rerender({ selected: hostedDefault, owner: 'bob' });
    expect(result.current.options).toBeUndefined();
    rerender({ selected: { ...model, videoUnderstanding: undefined }, owner: 'alice' });
    expect(result.current.options).toBeUndefined();
    rerender({ selected: hostedDefault, owner: 'alice' });
    expect(result.current.options).toEqual({ execution: 'client', review: 'auto' });
  });

  it('offers a way around the hosted size limit only when GAIA processing is enabled', () => {
    const hosted = { ...policy, defaultExecutionMode: 'server' as const, maxHostedVideoBytes: 1_000_000 };
    const files = [{ ...clip, sourceFile: new File([new ArrayBuffer(1_000_001)], 'scene.mp4') }];
    const { rerender } = render(<Composer model={{ ...model, videoUnderstanding: hosted }} files={files} />);

    expect(screen.getByRole('alert')).toHaveTextContent('1 MB');
    expect(screen.getByRole('alert')).toHaveTextContent('Choose GAIA');
    change('Video processing', 'client');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(<Composer files={files} model={{
      ...model, videoUnderstanding: { ...hosted, allowedExecutionModes: ['server'] },
    }} />);
    expect(screen.getByRole('alert')).not.toHaveTextContent('Choose GAIA');
  });

  it('applies full review to one new video, even alongside an image, without leaking it to another clip', () => {
    const { rerender } = render(<Composer model={model} files={[image, clip]} />);
    change('Video review', 'full');
    expect(screen.getByText(/samples span the entire video/i)).toBeVisible();
    expect(request()).toEqual({ execution: 'client', review: 'full' });

    rerender(<Composer model={model} files={[clip, { ...clip }]} />);
    expect(screen.queryByLabelText('Video review')).not.toBeInTheDocument();
    expect(request().review).toBe('auto');

    rerender(<Composer model={model} files={[{ ...clip }]} />);
    expect(screen.getByLabelText('Video review')).toHaveValue('auto');
  });

  it('validates fractional ranges, locks controls during submission and drops times on reset', () => {
    const { rerender } = render(<Composer model={model} files={[clip]} />);
    change('Video processing', 'server');
    change('Video review', 'range');
    expect(screen.getByRole('alert')).toHaveTextContent(/between 0 and 9 seconds/i);
    expect(screen.getByText(/keeps the full original/i)).toBeVisible();

    change('Start (s)', '3.25');
    change('End (s)', '9.01');
    expect(screen.getByRole('alert')).toBeVisible();
    change('End (s)', '5.75');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(request()).toEqual({ execution: 'server', review: 'range', startSeconds: 3.25, endSeconds: 5.75 });

    rerender(<Composer model={model} files={[clip]} busy />);
    for (const field of ['Video processing', 'Video review', 'Start (s)', 'End (s)']) {
      expect(screen.getByLabelText(field)).toBeDisabled();
    }

    rerender(<Composer model={model} files={[clip]} />);
    change('Video review', 'auto');
    expect(screen.queryByLabelText('End (s)')).not.toBeInTheDocument();
    expect(request()).toEqual({ execution: 'server', review: 'auto' });
  });

  it('rejects empty, non-finite, reversed and out-of-bounds timestamps before sending', () => {
    for (const [from, to] of [[' ', '1'], ['0', 'NaN'], ['-1', '2'], ['2', '2'], ['3', '1'], ['0', '86400.1']]) {
      expect(rangeIssue(from, to)).toBeDefined();
    }
    expect(rangeIssue('0', '86400')).toBeUndefined();
    expect(rangeIssue('0', '9', 9)).toBeUndefined();
  });
});

const directClip = (name: string) => ({
  type: 'video/mp4', data: '', sourceFile: new File(['a'], name, { type: 'video/mp4' }),
});

function mediaService() {
  const uploadVideo = vi.fn();
  const getMedia = vi.fn();
  const service = { uploadVideo, getMedia } as unknown as MediaService;
  return { service, uploadVideo, getMedia };
}

describe('preparing chat video attachments', () => {
  it('refreshes successful uploads on partial retry and preserves attachment order', async () => {
    const { service, uploadVideo, getMedia } = mediaService();
    const first = directClip('first.mp4');
    const second = directClip('second.mp4');
    const { signal } = new AbortController();
    const progress = vi.fn();
    const prepare = () => prepareAttachments([first, image, second], service, 'alice', true, signal, progress);
    uploadVideo.mockResolvedValueOnce({ type: 'video', id: 'one', signedUrl: '/old' })
      .mockRejectedValueOnce(new Error('Interrupted'))
      .mockResolvedValueOnce({ type: 'video', id: 'two', signedUrl: '/second' });
    getMedia.mockResolvedValue({ type: 'video', id: 'one', signedUrl: '/new', signedUrlExpiresAt: 'later' });

    await expect(prepare()).rejects.toThrow('Interrupted');
    await expect(prepare()).resolves.toEqual([
      { type: 'video/mp4', mediaId: 'one', data: '/new', urlExpiresAt: 'later' },
      { type: 'image/png', data: 'data:image/png;base64,Yg==' },
      { type: 'video/mp4', mediaId: 'two', data: '/second' },
    ]);
    expect(uploadVideo.mock.calls).toEqual([[first.sourceFile, signal], [second.sourceFile, signal], [second.sourceFile, signal]]);
    expect(getMedia).toHaveBeenCalledWith('one', signal);
    expect(progress.mock.calls).toEqual([[1], [2], [1], [2]]);
  });

  it('never reuses an upload receipt across accounts or caches a non-video receipt', async () => {
    const { service, uploadVideo, getMedia } = mediaService();
    const files = [directClip('same.mp4')];
    const prepare = (owner: string) => prepareAttachments(files, service, owner, true, new AbortController().signal, vi.fn());
    uploadVideo.mockResolvedValueOnce({ type: 'image', id: 'wrong' })
      .mockResolvedValueOnce({ type: 'video', id: 'first' })
      .mockResolvedValueOnce({ type: 'video', id: 'second' });

    await expect(prepare('alice')).rejects.toThrow(/receipt/i);
    expect((await prepare('alice'))[0].mediaId).toBe('first');
    expect((await prepare('bob'))[0].mediaId).toBe('second');
    expect(getMedia).not.toHaveBeenCalled();
  });

  it('honors cancellation before the next upload', async () => {
    const { service, uploadVideo } = mediaService();
    const controller = new AbortController();
    uploadVideo.mockImplementationOnce(() => {
      controller.abort();
      return { type: 'video', id: 'one' };
    });

    const files = [directClip('one.mp4'), directClip('two.mp4')];
    await expect(prepareAttachments(files, service, 'alice', true, controller.signal, vi.fn()))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(uploadVideo).toHaveBeenCalledTimes(1);
  });

  it('falls back to inline data URLs without a media upload on older catalogs', async () => {
    const { service, uploadVideo } = mediaService();
    const files = [directClip('small.mp4'), image];
    const progress = vi.fn();

    await expect(prepareAttachments(files, service, 'alice', false, new AbortController().signal, progress)).resolves.toEqual([
      { type: 'video/mp4', data: 'data:video/mp4;base64,YQ==' },
      { type: 'image/png', data: 'data:image/png;base64,Yg==' },
    ]);
    expect(uploadVideo).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalled();
  });
});
