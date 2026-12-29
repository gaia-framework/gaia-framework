import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FiChevronRight, FiHeadphones, FiPhone } from 'react-icons/fi';
import type { CallLine } from '@gaia-framework/code-preview-client';
import { TurnText } from '@gaia-framework/code-preview-client/react';
import { SpeechContext, VoiceActions } from '../AnswerActions';
import { isTaskStatus, transcriptGroups, transcriptText } from './mergeTranscript';
import { needsLocalPaging, transcriptPage, type TranscriptPage } from './transcriptPage';

type Props = {
  id: string;
  active: boolean;
  incoming: CallLine[];
};

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function timestamp(at: string, showDate = false) {
  const value = new Date(at);
  if (!Number.isFinite(value.getTime())) return '';
  if (!showDate) return time.format(value);
  const now = new Date();
  const formatter = value.getFullYear() === now.getFullYear() ? date : fullDate;
  const day = value.toDateString() === now.toDateString() ? 'Today' : formatter.format(value);
  return day + ' · ' + time.format(value);
}

export const Transcript = memo(function Transcript({ id, active, incoming }: Props) {
  const sound = useContext(SpeechContext)!;
  const [source, setSource] = useState<TranscriptPage>({ messages: [] });
  const [refreshed, setRefreshed] = useState(false);
  const [pagesBack, setPagesBack] = useState(0);
  const saved = useMemo(() => transcriptPage(source, pagesBack), [source, pagesBack]);
  const [cursor, setCursor] = useState<{ before: string } | { after: string }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [browsing, setBrowsing] = useState(false);
  const archive = useRef<HTMLDivElement>(null);
  const loaded = useRef<'before' | 'after' | undefined>(undefined);

  useEffect(() => {
    if (active) {
      setRefreshed(false);
      setCursor(undefined);
      setBrowsing(false);
      setPagesBack(0);
    }
  }, [active]);

  useEffect(() => {
    // Live captions arrive over the call connection. Refresh saved messages
    // once at hangup instead of fetching past calls on every call start.
    if (!id || active) return;
    const controller = new AbortController();
    setLoading(true);
    void sound.api
      .history(id, controller.signal, cursor)
      .then((page) => {
        if (!controller.signal.aborted) {
          if (cursor) loaded.current = 'before' in cursor ? 'before' : 'after';
          setPagesBack(0);
          setSource(page);
          setRefreshed(true);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, sound.api, active, attempt, cursor]);

  useLayoutEffect(() => {
    const edge = loaded.current;
    loaded.current = undefined;
    const view = archive.current;
    if (!edge || !view) return;

    // A single call may straddle pages. Continue at the adjoining message
    // instead of leaving the viewport halfway through a different exchange.
    const earlier = edge === 'before';
    const call = view.querySelector(earlier ? 'details:first-of-type' : 'details:last-of-type');
    const entry = call?.querySelector<HTMLElement>(
      earlier ? '.call-line:last-child' : '.call-line:first-child',
    );
    const target = entry ?? call?.querySelector('summary');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: entry && earlier ? 'end' : 'start' });
  }, [saved]);

  // Hangup can flush another recording and shift the paging boundary. Live
  // captions are a fallback until the archive refreshes, never a second page.
  const groups = useMemo(() => {
    if (active) return transcriptGroups([], incoming);
    return transcriptGroups(saved.messages, refreshed && saved.messages.length ? [] : incoming);
  }, [active, saved, incoming, refreshed]);

  // A replay can start while another page is in flight. Keep written-answer
  // audio independent and stop only a recording that loses its controls.
  const replay = useRef<string | undefined>(undefined);
  const { playing, stop } = sound;
  useLayoutEffect(() => {
    if (playing && groups.some((lines) => lines.some((line) => line.id === playing))) {
      replay.current = playing;
      return;
    }
    if (playing && replay.current === playing) stop();
    replay.current = undefined;
  }, [groups, playing, stop]);
  const latest = incoming.at(-1);
  const live = active && latest ? groups.find((lines) => lines[0].callId === latest.callId) : undefined;
  const paged = !!(saved.before || saved.after);
  const single = groups.length === 1 && !paged;

  function navigate(next?: typeof cursor) {
    if (sound.playing && groups.some((lines) => lines.some((line) => line.id === sound.playing))) {
      sound.stop();
    }
    if (needsLocalPaging(source)) {
      const edge = next && ('before' in next ? 'before' : 'after');
      loaded.current = edge;
      const step = edge === 'before' ? 1 : -1;
      setPagesBack((page) => (edge ? page + step : 0));
      return;
    }
    setCursor(next);
  }

  const warning = error && !active && (
    <output className="speech-warning">
      Couldn’t refresh call history.{' '}
      <button type="button" disabled={loading} onClick={() => setAttempt((n) => n + 1)}>
        Retry
      </button>
    </output>
  );
  const retryEarlier = browsing && cursor && 'before' in cursor;

  return (
    <>
      {!retryEarlier && warning}
      {live && <CallTranscript key="live" id={id} lines={live} active label="Current call" />}
      {!active && single && <CallTranscript key="saved" id={id} lines={groups[0]} label="Call history" />}
      {!active && !single && (groups.length > 0 || paged) && (
        <details
          className="call-history past-calls"
          open={browsing}
          onToggle={(event) => {
            const open = event.currentTarget.open;
            setBrowsing(open);
            if (!open) navigate();
          }}
        >
          <summary>
            <FiHeadphones aria-hidden="true" />
            Call history
            <FiChevronRight aria-hidden="true" />
          </summary>
          {browsing && (
            <div className="saved-calls" ref={archive} aria-busy={loading}>
              {saved.after && (!warning || retryEarlier) && (
                <button type="button" disabled={loading} onClick={() => navigate({ after: saved.after! })}>
                  Later messages
                </button>
              )}
              {groups
                .slice()
                .reverse()
                .map((lines) => (
                  <CallTranscript
                    key={lines[0].callId ?? 'history'}
                    id={id}
                    lines={lines}
                    label={lines[0].callId ? 'Voice call' : 'Saved messages'}
                    preview={lines.find((line) => line.speaker === 'user')?.text.trim()}
                  />
                ))}
              {retryEarlier && warning}
              {saved.before && !(retryEarlier && warning) && (
                <button type="button" disabled={loading} onClick={() => navigate({ before: saved.before! })}>
                  Earlier messages
                </button>
              )}
            </div>
          )}
        </details>
      )}
    </>
  );
});

function CallTranscript({
  id,
  active = false,
  lines,
  label,
  preview,
}: Readonly<{
  id: string;
  active?: boolean;
  lines: CallLine[];
  label: string;
  preview?: string;
}>) {
  const sound = useContext(SpeechContext)!;
  const first = lines[0];
  const [expanded, setExpanded] = useState(active);
  const newest = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  // Follow the live transcript, not the review controls below it. Scrolling
  // back to a previous reply suspends automatic following for the reader.
  useEffect(() => {
    const log = newest.current;
    const view = log?.closest('.scroll');
    if (!view || !log || !active || !expanded) return;
    follow.current = true;
    const track = () => {
      follow.current = log.getBoundingClientRect().bottom <= view.getBoundingClientRect().bottom + 48;
    };
    const resize = new ResizeObserver(() => {
      if (follow.current) log.lastElementChild?.scrollIntoView({ block: 'nearest' });
    });
    view.addEventListener('scroll', track, { passive: true });
    resize.observe(view);
    resize.observe(log);
    return () => {
      resize.disconnect();
      view.removeEventListener('scroll', track);
    };
  }, [active, expanded]);

  return (
    <details
      className="call-history"
      open={expanded}
      onToggle={(event) => {
        const open = event.currentTarget.open;
        setExpanded(open);
        if (!open && sound.playing && lines.some((line) => line.id === sound.playing)) {
          sound.stop();
        }
      }}
    >
      <summary>
        {preview ? <FiPhone aria-hidden="true" /> : <FiHeadphones aria-hidden="true" />}
        <span className="call-title">
          <span className="call-heading">{label}</span>
          {first.callId && <time dateTime={first.at}>{timestamp(first.at, !active)}</time>}
        </span>
        {!expanded && preview && (
          <span className="call-preview" title={preview}>
            {preview}
          </span>
        )}
        <FiChevronRight aria-hidden="true" />
      </summary>
      {expanded && (
        <div role="log" aria-label="Call transcript" aria-live={active ? 'polite' : 'off'} ref={newest}>
          {lines.map((line, index) => {
            const status = isTaskStatus(line);
            const content = transcriptText(line);
            const newDay =
              index > 0 && new Date(line.at).toDateString() !== new Date(lines[index - 1].at).toDateString();
            const speakerLabel = () => {
              if (line.speaker === 'user') return 'You';
              if (status) return 'Task status';
              return 'Voice assistant';
            };

            return (
              <div
                key={line.id}
                tabIndex={-1}
                className="call-line"
                data-speaker={status ? 'status' : line.speaker}
              >
                <span>
                  {speakerLabel()}
                  {' · '}
                  <time dateTime={line.at}>{timestamp(line.at, !first.callId || newDay)}</time>
                </span>
                <div className="call-content">{status ? <TurnText text={content} /> : content}</div>
                {(line.speaker === 'assistant' || !active) && (
                  <VoiceActions
                    id={id}
                    lineId={line.speaker === 'assistant' && line.clip && !active ? line.id : undefined}
                    text={content}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </details>
  );
}
