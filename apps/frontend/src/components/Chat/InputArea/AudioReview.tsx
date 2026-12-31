import { useState } from 'react';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import type { Base64File } from '../../../types';
import { rangeIssue } from './VideoReview';

type Selection = { file?: Base64File; start: string; end: string; range: boolean };

export function useAudioReview(files: Base64File[], model?: LLMInfo) {
  const [selection, set] = useState<Selection>();
  const recordings = files.filter(file => file.type.startsWith('audio/'));
  const segment = model?.inputLimits?.audioSegmentSeconds;
  if (!segment || !recordings.length) return {};

  const file = recordings.length === 1 ? recordings[0] : undefined;
  const current = file && selection?.file === file ? selection : { file, start: '0', end: '', range: false };
  const options = current.range ? {
    review: 'range' as const, startSeconds: Number(current.start), endSeconds: Number(current.end),
  } : undefined;
  const seconds = options ? options.endSeconds - options.startSeconds
    : recordings.reduce((total, item) => total + (item.durationSeconds ?? 0), 0);

  return {
    options,
    issue: current.range ? rangeIssue(current.start, current.end, file?.durationSeconds) : undefined,
    controls: { current, set, segment, seconds },
  };
}

type Props = Readonly<{ controls: NonNullable<ReturnType<typeof useAudioReview>['controls']>; busy: boolean }>;

export function AudioReview({ controls, busy }: Props) {
  const { current, set, segment, seconds } = controls;
  if (!current.file && seconds <= segment) return null;
  return (
    <fieldset className="video-review" aria-label="Audio analysis" disabled={busy}>
      {current.file && <label>{"Audio review"}
        <select value={current.range ? 'range' : 'all'} onChange={event => set({ ...current, range: event.target.value === 'range' })}>
          <option value="all">Full recording</option>
          <option value="range">Time range</option>
        </select>
      </label>}
      {current.range && <div className="review-time-range">
        <label>{"Start (s)"}
          <input aria-label="Audio start (s)" type="number" inputMode="decimal" min="0" step="any"
            onFocus={event => event.currentTarget.select()} value={current.start}
            onChange={event => set({ ...current, start: event.target.value })} />
        </label>
        <label>{"End (s)"}
          <input aria-label="Audio end (s)" type="number" inputMode="decimal" min="0" step="any"
            onFocus={event => event.currentTarget.select()} max={current.file?.durationSeconds} value={current.end}
            onChange={event => set({ ...current, end: event.target.value })} />
        </label>
      </div>}
      {current.range && <div className="video-review-help">
        Only this section is sent for this turn. GAIA saves the full recording.
      </div>}
      {seconds > segment && <div className="video-review-help">
        GAIA will analyze this audio in sections and combine the findings. Extra requests may increase cost.
      </div>}
    </fieldset>
  );
}
