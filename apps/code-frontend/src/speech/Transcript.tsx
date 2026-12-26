import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { FiChevronRight, FiHeadphones } from 'react-icons/fi';
import type { CallLine } from '@gaia-framework/code-preview-client';
import { TurnText } from '@gaia-framework/code-preview-client/react';
import { SpeechContext, VoiceActions } from './AnswerActions';
import { callGroups, isTaskStatus, mergeTranscript, transcriptText } from './mergeTranscript';

type Props = {
  id: string;
  active: boolean;
  incoming: CallLine[];
};

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function timestamp(at: string, showDate = false) {
  const value = new Date(at);
  if (!Number.isFinite(value.getTime())) return '';
  return showDate && value.toDateString() !== new Date().toDateString()
    ? date.format(value) + ' · ' + time.format(value)
    : time.format(value);
}

export const Transcript = memo(function Transcript({ id, active, incoming }: Props) {
  const sound = useContext(SpeechContext)!;
  const [saved, update] = useState<{ messages: CallLine[]; before?: string; after?: string }>({
    messages: [],
  });
  const [cursor, go] = useState<{ before: string } | { after: string }>();
  const [loading, setLoading] = useState(false);
  const [error, warn] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (active) go(undefined);
  }, [active]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setLoading(true);
    void sound.api
      .history(id, controller.signal, active ? undefined : cursor)
      .then((page) => {
        if (!controller.signal.aborted) {
          update(page);
          warn(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) warn(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, sound.api, active, attempt, cursor]);

  const groups = useMemo(
    () => callGroups(mergeTranscript(saved.messages, saved.after ? [] : incoming)),
    [saved, incoming],
  );
  const latest = saved.after ? undefined : incoming.at(-1);

  function navigate(next?: typeof cursor) {
    sound.stop();
    go(next);
  }

  const [browsing, browse] = useState(false);
  const last = !saved.after ? groups.at(-1) : undefined;
  const earlier = last ? groups.slice(0, -1) : groups;
  const showEarlier = !!(earlier.length || saved.before || saved.after);
  const visible = browsing && showEarlier && !active;
  return (
    <>
      {error && (
        <div role="status" className="speech-warning">
          Couldn’t refresh call history.{' '}
          <button type="button" onClick={() => retry((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
      {showEarlier && !active && (
        <details
          className="call-history past-calls"
          open={visible}
          onToggle={(event) => {
            browse(event.currentTarget.open);
            if (!event.currentTarget.open && cursor) navigate();
            else if (
              !event.currentTarget.open &&
              earlier.some((lines) => lines.some((line) => line.id === sound.playing))
            )
              sound.stop();
          }}
        >
          <summary>
            <FiHeadphones aria-hidden="true" />
            Call history
            <FiChevronRight aria-hidden="true" />
          </summary>
          {visible && (
            <>
              {(saved.before || saved.after) && (
                <nav className="voice-pages" aria-label="Voice history">
                  <button
                    disabled={loading || !saved.before}
                    onClick={() => navigate({ before: saved.before! })}
                  >
                    Earlier voice messages
                  </button>
                  {saved.after && (
                    <>
                      <button disabled={loading} onClick={() => navigate({ after: saved.after! })}>
                        Newer
                      </button>
                      <button disabled={loading} onClick={() => navigate()}>
                        Latest
                      </button>
                    </>
                  )}
                </nav>
              )}
              {earlier.map((lines) => (
                <CallTranscript key={lines[0].callId ?? 'history'} id={id} lines={lines} active={false} />
              ))}
            </>
          )}
        </details>
      )}
      {last && (
        <CallTranscript
          key={last[0].callId ?? 'history'}
          id={id}
          active={active}
          lines={last}
          recent
          latest={latest && latest.callId === last[0].callId ? latest.id : undefined}
        />
      )}
    </>
  );
});

function CallTranscript({
  id,
  active,
  lines,
  latest,
  recent,
}: {
  id: string;
  active: boolean;
  lines: CallLine[];
  latest?: string;
  recent?: boolean;
}) {
  const sound = useContext(SpeechContext)!;
  const first = lines[0];
  const [expanded, expand] = useState(!!latest);
  const newest = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const receiving = active && !!latest;
  const label =
    !first.callId && !latest ? 'Call history' : recent && !receiving ? 'Last voice call' : 'Voice call';

  useEffect(() => {
    if (receiving) expand(true);
  }, [receiving]);

  // Follow the live transcript, not the review controls below it. Scrolling
  // back to a previous reply suspends automatic following for the reader.
  useEffect(() => {
    const log = newest.current;
    const view = log?.closest('.scroll');
    if (!view || !log || !receiving || !expanded) return;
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
  }, [receiving, expanded]);

  return (
    <details
      className="call-history"
      open={expanded}
      onToggle={(event) => {
        const open = event.currentTarget.open;
        expand(open);
        if (!open && sound.playing && lines.some((line) => line.id === sound.playing)) {
          sound.stop();
        }
      }}
    >
      <summary>
        <FiHeadphones aria-hidden="true" />
        {label}
        {first.callId && <time dateTime={first.at}>{timestamp(first.at, true)}</time>}
        <FiChevronRight aria-hidden="true" />
      </summary>
      {expanded && (
        <div role="log" aria-label="Call transcript" aria-live={receiving ? 'polite' : 'off'} ref={newest}>
          {lines.map((line) => {
            const status = isTaskStatus(line);
            const content = transcriptText(line);
            return (
              <div key={line.id} className="call-line" data-speaker={status ? 'status' : line.speaker}>
                <span>
                  {line.speaker === 'user' ? 'You' : status ? 'Task status' : 'Voice assistant'}
                  {' · '}
                  <time dateTime={line.at}>{timestamp(line.at, !first.callId)}</time>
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
