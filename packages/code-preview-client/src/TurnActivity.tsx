import { useEffect, useId, useRef, useState } from 'react';
import type { CodeActivity } from './CodeClient';
import { reasoningLabel } from './Reasoning';
import { contextLabel, groupEntries, ToolGroup, type ActivitySource } from './ToolGroup';
import './turn-activity.css';

type Props = ActivitySource & {
  activity?: CodeActivity;
  model: string;
  reasoningEffort?: string;
  message?: string;
  summary?: string;
};

// Keep activity inert. Render short spans of emphasis and code without parsing
// links, images or HTML from a model response into interactive elements.
export function TurnText({ text }: { text: string }) {
  const spans = text.split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g);
  return (
    <>
      {spans.map((span, i) => {
        if (i % 2 === 0) return span;
        if (span.startsWith('**')) return <strong key={i}>{span.slice(2, -2)}</strong>;
        return (
          <code className="turn-inline-code" key={i}>
            {span.slice(1, -1)}
          </code>
        );
      })}
    </>
  );
}

function timestamp(at: string) {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function duration(activity: CodeActivity, now: number) {
  const end = activity.finishedAt ? Date.parse(activity.finishedAt) : now;
  const seconds = Math.max(0, Math.floor((end - Date.parse(activity.startedAt)) / 1000));
  if (!Number.isFinite(seconds)) return '';
  if (seconds === 0) return '<1s';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && hours + 'h', (hours || minutes) && minutes + 'm', (seconds % 60) + 's']
    .filter(Boolean)
    .join(' ');
}

function Inspector({ activity, model, reasoningEffort, summary, api, sessionId }: Props) {
  const context = contextLabel(activity?.context);
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, toggle] = useState(false);
  const [inspecting, inspect] = useState(false);
  const [feedback, setFeedback] = useState('');
  const heading = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) toggle(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function closeMenu() {
    toggle(false);
    opener.current?.focus({ preventScroll: true });
  }

  async function copy() {
    closeMenu();
    try {
      await navigator.clipboard.writeText(summary!);
      setFeedback('Copied');
    } catch {
      setFeedback('Select the answer to copy it manually.');
    }
  }

  return (
    <div
      className="code-message-actions"
      ref={menu}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) toggle(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') closeMenu();
      }}
    >
      <span role="status">{feedback}</span>
      <button
        type="button"
        ref={opener}
        aria-label="Message actions"
        title="Message actions"
        aria-expanded={open}
        onClick={() => {
          setFeedback('');
          toggle(!open);
        }}
      >
        <svg width="18" height="18" aria-hidden="true" viewBox="0 0 18 18" fill="currentColor">
          {[3, 9, 15].map((cx) => (
            <circle cx={cx} cy="9" r="1.4" key={cx} />
          ))}
        </svg>
      </button>
      {open && (
        <div className="code-message-menu">
          <button
            type="button"
            onClick={() => {
              closeMenu();
              inspect(true);
              dialog.current?.showModal();
            }}
          >
            Inspect run
          </button>
          {summary && (
            <button type="button" onClick={copy}>
              Copy response
            </button>
          )}
        </div>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={heading}
        className="code-inspection"
        onClose={() => inspect(false)}
      >
        <div className="code-inspection-title">
          <h2 id={heading}>Run details</h2>
          <button type="button" aria-label="Close run details" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </div>
        {inspecting && (
          <>
            <dl>
              <dt>Model</dt>
              <dd>{model}</dd>
              {reasoningEffort && (
                <>
                  <dt>Reasoning effort</dt>
                  <dd>{reasoningLabel(reasoningEffort)}</dd>
                </>
              )}
              {activity && (
                <>
                  <dt>Status</dt>
                  <dd className="run-state">{activity.status}</dd>
                  <dt>Started</dt>
                  <dd>{new Date(activity.startedAt).toLocaleString()}</dd>
                  {activity.finishedAt && (
                    <>
                      <dt>Finished</dt>
                      <dd>{new Date(activity.finishedAt).toLocaleString()}</dd>
                    </>
                  )}
                  {activity.inputTokens != null && (
                    <>
                      <dt>Input tokens</dt>
                      <dd>{activity.inputTokens.toLocaleString()}</dd>
                    </>
                  )}
                  {activity.outputTokens != null && (
                    <>
                      <dt>Output tokens</dt>
                      <dd>{activity.outputTokens.toLocaleString()}</dd>
                    </>
                  )}
                  {context && (
                    <>
                      <dt>Last input</dt>
                      <dd>
                        {context.text} · {context.tokens} ({activity.context?.accuracy})
                      </dd>
                    </>
                  )}
                  <dt>Code run ID</dt>
                  <dd>
                    <code>{activity.id}</code>
                  </dd>
                </>
              )}
            </dl>
            {!activity && <p>This turn was saved without a run timeline.</p>}
            {activity?.inputTokens != null && (
              <small>Token totals include all model requests in this run.</small>
            )}
            {activity && activity.entries.length > 0 && (
              <Timeline activity={activity} api={api} sessionId={sessionId} />
            )}
            {activity && <Reasoning activity={activity} />}
          </>
        )}
      </dialog>
    </div>
  );
}

function Timeline({ activity, ...source }: ActivitySource & { activity: CodeActivity }) {
  const notes = groupEntries(activity);
  return (
    <div className="code-run-timeline">
      {!!activity.omitted && <small>{activity.omitted} earlier updates omitted</small>}
      {notes.map((items, i) => {
        const item = items[0];
        return item.operation ? (
          <ToolGroup key={item.id} items={items} {...source} />
        ) : (
          <div key={item.at + i} className={'run-entry run-' + item.kind}>
            <time dateTime={item.at}>{timestamp(item.at)}</time>
            <span>
              <TurnText text={item.text} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Reasoning({ activity }: { activity: CodeActivity }) {
  const notes = activity.entries.filter((item) => item.kind === 'reasoning');
  const count = notes.length;
  const [reading, read] = useState(false);
  if (!count) return null;
  return (
    <details className="reasoning-notes" onToggle={(event) => read(event.currentTarget.open)}>
      <summary>
        {reading ? 'Hide reasoning' : 'Show reasoning'}
        {count > 1 ? ' (' + count + ')' : ''}
      </summary>
      <small>Summaries from this turn</small>
      {reading &&
        notes.map((item, i) => (
          <div className="run-entry" key={i}>
            <time dateTime={item.at}>
              {count > 1 && i + 1 + ' · '}
              {timestamp(item.at)}
            </time>
            <span>
              <TurnText text={item.text} />
            </span>
          </div>
        ))}
    </details>
  );
}

export function TurnActivity({ activity, message, summary, model, ...source }: Props) {
  const live = activity?.status === 'running';
  const [now, setNow] = useState(Date.now);
  const [expanded, expand] = useState(false);
  useEffect(() => {
    if (!live) return;
    const refresh = () => setNow(Date.now());
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [live]);
  const label = live ? 'Working for' : 'Worked for';
  const latest = live
    ? [...activity.entries].reverse().find((item) => item.kind === 'progress' || item.kind === 'tool')
    : undefined;
  const compacted = activity?.entries.filter((item) => item.kind === 'compaction').at(-1);
  const lastGroup = activity && !expanded ? activity.entries.filter((item) => item.operation) : [];

  return (
    <div className="code-run">
      <div className="code-run-heading">
        {activity && (
          <button
            type="button"
            className={'code-run-duration' + (live ? ' live' : '')}
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            {live && <span className="code-run-dot" />}
            {label} {duration(activity, now)}
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d={expanded ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} />
            </svg>
          </button>
        )}
        <Inspector activity={activity} model={model} summary={summary} {...source} />
      </div>
      {live && !expanded && !latest?.operation && (
        <div role="status" className="code-live-text">
          <TurnText text={latest?.text || message || ''} />
        </div>
      )}
      {!expanded && lastGroup[0] && <ToolGroup key={lastGroup[0].id} items={lastGroup} {...source} />}
      {expanded &&
        activity &&
        (activity.entries.some((entry) => entry.kind !== 'reasoning') ? (
          <Timeline activity={activity} {...source} />
        ) : (
          <small>{live ? message : 'No intermediate updates recorded.'}</small>
        ))}
      {activity && <Reasoning activity={activity} />}
      {compacted && !expanded && (
        <div className="code-context-event" title={new Date(compacted.at).toLocaleString()}>
          {compacted.text}
        </div>
      )}
    </div>
  );
}
