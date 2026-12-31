import type { CreateRunParams, LLMInfo } from '@gaia-framework/browser-sdk';
import { useState } from 'react';
import type { Base64File } from '../../../types';
import type { MediaService } from '../../../services/MediaService';
import { convertFileToBase64 } from '../../../utils/fileUtils';
import './VideoReview.css';

type Options = NonNullable<CreateRunParams['videoUnderstanding']>;
type Execution = NonNullable<Options['execution']>;
type Review = NonNullable<Options['review']>;
type Selection = { video?: Base64File; mode: Review; start: string; end: string };
const reviewLabels = { auto: 'Automatic', full: 'Full video', range: 'Time range' };

const receipts = new WeakMap<File, { owner: string; id: string }>();

export function recordingUploadError(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('code' in error && error.code === 'audio_duration_exceeded') {
      return 'This recording exceeds the duration limit. Trim it before uploading.';
    }
    if ('status' in error && error.status === 413) return 'This recording is too large. Choose a smaller file.';
    if ('status' in error && error.status === 415) return 'This file could not be read. Check its format or choose another recording.';
  }
  return 'Upload interrupted. Your draft is saved. Send again to resume.';
}

export async function prepareAttachments(
  files: Base64File[], service: MediaService, owner: string, direct: boolean, signal: AbortSignal,
  onProgress: (current: number, percent?: number) => void, partBytes?: number,
) {
  const result = [];
  let uploaded = 0;
  for (const file of files) {
    signal.throwIfAborted();
    const source = file.sourceFile;
    if (source && direct) {
      onProgress(++uploaded);
      const saved = receipts.get(source);
      const media = saved?.owner === owner
        ? await service.getMedia(saved.id, signal)
        : await (partBytes
          ? service.uploadRecording(source, file.type, partBytes, signal, (sent, total) => onProgress(uploaded, Math.floor(100 * sent / total)))
          : service.uploadVideo(source, signal));
      if (!media.id || media.type !== (file.type.startsWith('audio/') ? 'audio' : 'video')) {
        throw new Error('Missing recording upload receipt.');
      }
      receipts.set(source, { owner, id: media.id });
      result.push({ type: file.type, data: media.signedUrl, mediaId: media.id, urlExpiresAt: media.signedUrlExpiresAt });
    } else {
      const data = source ? (await convertFileToBase64(source)).data : file.data;
      result.push({ type: file.type, data: `data:${file.type};base64,${data}` });
    }
  }
  return result;
}

export function rangeIssue(start: string, end: string, duration?: number, kind: 'audio' | 'video' = 'audio') {
  const limit = Math.min(86400, duration ?? 86400);
  if (!start.trim() || !end.trim() || !Number.isFinite(Number(start)) || !Number.isFinite(Number(end))
    || Number(start) < 0 || Number(end) <= Number(start) || Number(end) > limit) {
    return `For ${kind}, enter a start and a later end between 0 and ${Number(limit.toFixed(3))} seconds.`;
  }
}

export function useVideoReview(model: LLMInfo | undefined, files: Base64File[], history: boolean, owner?: string) {
  const videoFiles = files.filter(file => file.type === 'video/mp4');
  const video = videoFiles.length === 1 ? videoFiles[0] : undefined;
  const policy = model?.videoUnderstanding;
  const [preferences, setPreferences] = useState<Record<string, Execution>>({});
  const [selection, setSelection] = useState<Selection>();
  const key = JSON.stringify([owner, model?.id]);
  if (!policy?.allowedExecutionModes.length) return {};

  const hasPreference = policy.allowedExecutionModes.includes(preferences[key]);
  const execution = hasPreference ? preferences[key] : policy.defaultExecutionMode;
  const review = video && selection?.video === video && policy.reviewModes.includes(selection.mode)
    ? selection : { video, mode: 'auto' as const, start: '0', end: '' };
  const range = review.mode === 'range';
  const options: Options = {
    execution, review: review.mode,
    ...(range ? { startSeconds: Number(review.start), endSeconds: Number(review.end) } : {}),
  };

  const settings = {
    policy, execution, review, setSelection,
    setExecution: (mode: Execution) => setPreferences(previous => ({ ...previous, [key]: mode })),
  };
  const hostedLimit = execution === 'server' ? policy.maxHostedVideoBytes : undefined;
  const oversized = hostedLimit && videoFiles.some(file => (file.sourceFile?.size ?? file.data.length * 0.75) > hostedLimit);
  const hasVideo = videoFiles.length > 0 || history;
  return {
    settings,
    // The backend can recall a clip outside the client's loaded history. Honor the
    // selected mode even then, without carrying a prior clip's time range forward.
    options: hasVideo || hasPreference ? options : undefined,
    issue: oversized ? `This video exceeds the hosted limit (${Math.ceil(hostedLimit / 1_000_000)} MB). `
      + (policy.allowedExecutionModes.includes('client') ? 'Choose GAIA in Chat settings or use a smaller file.' : 'Use a smaller file.')
      : range ? rangeIssue(review.start, review.end, video?.durationSeconds, 'video') : undefined,
    controls: hasVideo ? settings : undefined,
  };
}

type VideoControls = NonNullable<ReturnType<typeof useVideoReview>['controls']>;

type ControlProps = Readonly<{ controls: VideoControls; busy: boolean }>;

export function ProcessingSetting({ controls, busy }: ControlProps) {
  const { policy, execution, setExecution } = controls;
  const hours = (policy.hostedFileExpirySeconds ?? 3600) / 3600;
  const expiry = Number.isInteger(hours) ? `${hours} hour${hours === 1 ? '' : 's'}` : `${hours * 3600} seconds`;

  return (
    <div className="generation-settings-menu__section recording-settings">
      <label>
        <strong>Video processing</strong>
        {policy.allowedExecutionModes.length > 1 ? (
          <select aria-label="Video processing" disabled={busy} value={execution} onChange={event => setExecution(event.target.value as Execution)}>
            {policy.allowedExecutionModes.map(mode => <option key={mode} value={mode}>
              {mode === 'client' ? 'GAIA' : 'OpenAI hosted'}
            </option>)}
          </select>
        ) : <span>{execution === 'server' ? 'OpenAI hosted' : 'GAIA'}</span>}
      </label>
      <small>{execution === 'server'
        ? `OpenAI holds temporary copies for ${expiry}, including earlier videos used in this chat.`
        : 'GAIA shares sampled frames and requested audio with the model.'}</small>
      {execution === 'server' && policy.hostedToolStrategy === 'separate_review' && (
        <small>With GAIA tools enabled, a separate video review can take longer and cost more.</small>
      )}
    </div>
  );
}

export function VideoReview({ controls, busy }: ControlProps) {
  const { policy, review, setSelection, execution } = controls;
  const range = review.mode === 'range';
  if (!review.video || policy.reviewModes.length < 2) return null;

  return (
    <fieldset className="video-review" aria-label="Video analysis" disabled={busy}>
      <label>
        <span>Video review <small className="review-processor">· {execution === 'server' ? 'OpenAI hosted' : 'GAIA'}</small></span>
        <select aria-label="Video review" value={review.mode} onChange={event => setSelection({ ...review, mode: event.target.value as Review })}>
          {policy.reviewModes.map(mode => <option key={mode} value={mode}>{reviewLabels[mode]}</option>)}
        </select>
      </label>
      {range && <div className="review-time-range">
        <label>{"Start (s)"}
          <input type="number" inputMode="decimal" min="0" step="any"
            onFocus={event => event.currentTarget.select()} value={review.start}
            onChange={event => setSelection({ ...review, start: event.target.value })} />
        </label>
        <label>{"End (s)"}
          <input type="number" inputMode="decimal" min="0" step="any"
            onFocus={event => event.currentTarget.select()} max={review.video?.durationSeconds ?? 86400} value={review.end}
            onChange={event => setSelection({ ...review, end: event.target.value })} />
        </label>
      </div>}
      {review.mode !== 'auto' && <div className="video-review-help">
        {range ? 'This turn uses only the selected section. GAIA keeps the full original.'
          : 'Samples span the entire video. Brief events can be missed.'}
      </div>}
    </fieldset>
  );
}
