import { Fragment, type ReactNode, useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { occurrenceKeys } from '../occurrenceKeys';
import { turnBlocks } from './TurnBlocks';
import type { CodeActivity, CodeClarification } from '../CodeClient';
import { reasoningLabel } from '../models/Reasoning';
import { contextLabel } from '../models/ContextMeter';
import { ToolGroup, type ActivitySource } from './ToolGroup';
import { timelineRows, type ReplyRow } from './TimelineRows';
import './turn-activity.css';

type Props = ActivitySource & {
  activity?: CodeActivity;
  clarifications?: CodeClarification[];
  model: string;
  reasoningEffort?: string;
  message?: string;
  summary?: string;
  actionsBelow?: boolean;
};

type TextProps = {
  text: string;
  paragraphs?: boolean;
  pulls?: readonly (string | undefined)[];
  renderCode?: (text: string, language: string) => ReactNode;
};

// Keep inline text inert. Only a completed snippet can offer a copy action.
export function TurnText({ text, renderCode, pulls, paragraphs }: Readonly<TextProps>) {
  if (!text.includes('```') && !text.includes('~~~')) return <InlineText text={text} pulls={pulls} paragraphs={paragraphs} />;

  const blockKey = occurrenceKeys();
  return (
    <>
      {turnBlocks(text).map((block) => {
        const key = blockKey(block.kind + ':' + block.text);
        if (block.kind === 'text') return <InlineText key={key} text={block.text} pulls={pulls} paragraphs={paragraphs} />;
        if (renderCode) return <Fragment key={key}>{renderCode(block.text, block.language)}</Fragment>;
        return (
          <code className="turn-code-block" key={key}>
            {block.text}
          </code>
        );
      })}
    </>
  );
}

// Apply paragraph spacing to finished prose only. Single line breaks, indentation,
// inline formatting, code blocks and the source used by Copy stay intact.
function InlineText({ text, pulls, paragraphs }: Readonly<TextProps>) {
  const key = occurrenceKeys();
  if (!paragraphs || text.includes('```') || text.includes('~~~')) return <InlineLines text={text} pulls={pulls} />;
  return <>{text.split(/\r?\n(?:[ \t]*\r?\n)+/).map(part => part && (
    <span className="turn-paragraph" key={key(part)}><InlineLines text={part} pulls={pulls} /></span>
  ))}</>;
}

// Render only canonical GitHub links present in the server's current authorized results.
function InlineLines({ text, pulls }: Readonly<TextProps>) {
  const key = occurrenceKeys();
  if (!pulls?.length || !text.includes('](https://github.com/')) return <InlineSpans text={text} />;
  return <>{text.split(/\r?\n/).map((line, index) => {
    const match = /^- \[([\w.-]+\/[\w.-]+) #([1-9]\d*)\]\((https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*)\)$/.exec(line);
    const link = match?.[3] === 'https://github.com/' + match?.[1] + '/pull/' + match?.[2] && pulls.includes(match[3]);
    return <Fragment key={key(line)}>{index ? '\n' : ''}{link ?
      <a href={match[3]} target="_blank" rel="noreferrer" className="turn-pr-link">
        {match[1]} <span>#{match[2]} ↗</span>
      </a> :
      <InlineSpans text={line} />}</Fragment>;
  })}</>;
}

function InlineSpans({ text }: Readonly<{ text: string }>) {
  const spanKey = occurrenceKeys();
  const spans = text.split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g);
  return (
    <>
      {spans.map((span, i): ReactNode => {
        if (i % 2 === 0) return span;
        if (span.startsWith('**')) return <strong key={spanKey(span)}>{span.slice(2, -2)}</strong>;
        return (
          <code className="turn-inline-code" key={spanKey(span)}>
            {span.slice(1, -1)}
          </code>
        );
      })}
    </>
  );
}

const clock = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});

function timestamp(at: string) {
  const value = Date.parse(at);
  return Number.isFinite(value) ? clock.format(value) : '';
}

function DisclosureChevron({ open }: Readonly<{ open: boolean }>) {
  return (
    <svg
      className="run-chevron"
      aria-hidden="true"
      focusable="false"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} />
    </svg>
  );
}

function ReasoningIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 16c0-3-4-3.7-4-8a7 7 0 0 1 14 0c0 4.3-4 5-4 8H9Zm0 3h6m-5 3h4" />
    </svg>
  );
}

function ReasoningButton({ count, open, toggle }: Readonly<{ count: number; open: boolean; toggle: () => void }>) {
  const total = count > 1 ? ' (' + count + ')' : '';
  return (
    <button
      type="button"
      className="run-reasoning-toggle"
      aria-label={(open ? 'Hide reasoning' : 'Show reasoning') + total}
      aria-expanded={open}
      title={open ? 'Hide reasoning summaries' : 'Show reasoning summaries'}
      onClick={toggle}
    >
      <ReasoningIcon />
      Reasoning{total}
      <DisclosureChevron open={open} />
    </button>
  );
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

// Keep the ticking clock independent of the transcript and expanded tool output.
function RunDuration({ activity }: Readonly<{ activity: CodeActivity }>) {
  const live = activity.status === 'running';
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(Date.now());
    const syncVisibility = () => {
      clearInterval(timer);
      if (document.hidden) return;
      tick();
      timer = setInterval(tick, 1000);
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, [live]);
  return (
    <>
      {live ? 'Working for' : 'Worked for'} {duration(activity, now)}
    </>
  );
}

function placeMessageMenu(menu: HTMLDivElement | null) {
  const viewport = menu?.closest('[data-message-viewport]');
  if (!menu || !viewport) return;

  const bounds = viewport.getBoundingClientRect();
  const rect = menu.getBoundingClientRect();
  if (rect.top < Math.max(0, bounds.top)) {
    menu.dataset.side = 'below';
  } else if (rect.bottom > Math.min(window.innerHeight, bounds.bottom)) {
    menu.dataset.side = 'above';
  }
}

export function Inspector({ activity, clarifications, model, reasoningEffort, summary, api, sessionId }: Readonly<Omit<Props, 'message' | 'actionsBelow' | 'openFile'>>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLFieldSetElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const heading = useId();
  const context = inspecting ? contextLabel(activity?.context) : undefined;
  useLayoutEffect(() => {
    if (inspecting) dialog.current?.showModal();
  }, [inspecting]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 3000);
    return () => clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    const tools = menu.current;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeMenu();
      }
    };
    document.addEventListener('pointerdown', outside);
    tools?.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      tools?.removeEventListener('keydown', escape);
    };
  }, [open]);

  function closeMenu() {
    setOpen(false);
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
    <fieldset
      className="code-message-actions"
      aria-label="Message tools"
      ref={menu}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <output>{feedback}</output>
      <button
        type="button"
        ref={opener}
        aria-label="Message actions"
        title="Message actions"
        aria-expanded={open}
        onClick={() => {
          setFeedback('');
          setOpen(!open);
        }}
      >
        <svg width="18" height="18" aria-hidden="true" viewBox="0 0 18 18" fill="currentColor">
          {[3, 9, 15].map((cx) => (
            <circle cx={cx} cy="9" r="1.4" key={cx} />
          ))}
        </svg>
      </button>
      {open && (
        <div className="code-message-menu" ref={placeMessageMenu}>
          <button
            type="button"
            onClick={() => {
              closeMenu();
              setInspecting(true);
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
      {inspecting && (
        <dialog
          ref={dialog}
          aria-labelledby={heading}
          className="code-inspection"
          onClose={() => setInspecting(false)}
        >
          <div className="code-inspection-title">
            <h2 id={heading}>Run details</h2>
            <button type="button" aria-label="Close run details" onClick={() => dialog.current?.close()}>
              ×
            </button>
          </div>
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
          {activity && (activity.entries.length > 0 || !!clarifications?.length) && (
            <Timeline key={activity.id} activity={activity} clarifications={clarifications} api={api} sessionId={sessionId} />
          )}
        </dialog>
      )}
    </fieldset>
  );
}

function SummaryRow({
  entry,
  number,
  count,
  collapsed,
  toggle,
}: Readonly<{
  entry: CodeActivity['entries'][number];
  number: number;
  count: number;
  collapsed: boolean;
  toggle: () => void;
}>) {
  const label = 'Reasoning summary' + (count > 1 ? ' ' + number + ' of ' + count : '');
  const heading = (
    <>
      <small>
        <ReasoningIcon />
        {label}
      </small>
      <time dateTime={entry.at}>{timestamp(entry.at)}</time>
    </>
  );
  return (
    <fieldset className="run-reasoning" aria-label={label}>
      {count > 1 ? (
        <button
          type="button"
          className="reasoning-heading"
          aria-label={label}
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          {heading}
          <DisclosureChevron open={!collapsed} />
        </button>
      ) : (
        <div className="reasoning-heading">{heading}</div>
      )}
      {!collapsed && (
        <span>
          <TurnText text={entry.text} />
        </span>
      )}
    </fieldset>
  );
}

function Reply({ at, reply }: Readonly<ReplyRow>) {
  return (
    <div className="run-entry">
      {at && <time dateTime={at}>{timestamp(at)}</time>}
      <dl className="run-reply" aria-label="Clarification">
        <dt>{reply.question}</dt>
        <dd>{reply.answer ? <strong>{reply.answer}</strong> : <em>Skipped</em>}</dd>
      </dl>
    </div>
  );
}

function Timeline({
  activity,
  clarifications,
  compact,
  ...source
}: Pick<Props, 'clarifications'> & ActivitySource & { activity: CodeActivity; compact?: boolean }) {
  const [visible, setVisible] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const summaries = activity.entries.filter((entry) => entry.kind === 'reasoning' && entry.text.trim());
  const count = summaries.length;

  // Keep each disclosure stable when the user switches views. Multiple entries
  // can arrive with the same timestamp, including in replayed sessions.
  const keys: string[] = [];
  if (visible) {
    const occurrences = new Map<string, number>();
    for (const entry of summaries) {
      const occurrence = (occurrences.get(entry.at) ?? 0) + 1;
      occurrences.set(entry.at, occurrence);
      keys.push(entry.id ?? entry.at + '/' + occurrence);
    }
  }

  function toggleSummary(key: string) {
    setFolded((previous) => {
      // Drop stale keys as a long run advances past its retained events.
      const next = new Set(keys.filter((id) => previous.has(id)));
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function summaryRow(entry: CodeActivity['entries'][number], index: number) {
    const key = keys[index];
    return (
      <SummaryRow
        key={key}
        entry={entry}
        number={index + 1}
        count={count}
        collapsed={count > 1 && folded.has(key)}
        toggle={() => toggleSummary(key)}
      />
    );
  }

  if (compact) {
    if (!count) return null;
    return (
      <div className="reasoning-notes">
        <ReasoningButton count={count} open={visible} toggle={() => setVisible(!visible)} />
        {visible && <div className="code-run-timeline">{summaries.map((entry, index) => summaryRow(entry, index))}</div>}
      </div>
    );
  }
  const notes = timelineRows(activity, clarifications);
  let ordinal = 0;
  return (
    <div className="code-run-timeline">
      {count > 0 && <ReasoningButton count={count} open={visible} toggle={() => setVisible(!visible)} />}
      {!!activity.omitted && <small>{activity.omitted} earlier updates omitted</small>}
      {notes.map((items, i): ReactNode => {
        if ('reply' in items) return <Reply key={items.id} {...items} />;
        const item = items[0];
        if (item.kind === 'reasoning') {
          if (!visible) return null;
          return items.map((entry) => (entry.text.trim() ? summaryRow(entry, ordinal++) : null));
        }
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

export function TurnActivity(props: Props) {
  // Remount disclosures only when a turn belongs to a different run.
  return <RunActivity key={props.activity?.id} {...props} />;
}

function compactActivity(entries: CodeActivity['entries']) {
  let latest: CodeActivity['entries'][number] | undefined;
  let compacted: CodeActivity['entries'][number] | undefined;
  const lastGroup: CodeActivity['entries'] = [];
  for (const item of entries) {
    if (item.kind === 'progress' || item.kind === 'tool') latest = item;
    if (item.kind === 'compaction') compacted = item;
    if (item.operation) lastGroup.push(item);
  }
  return { latest, compacted, lastGroup };
}

function RunActivity({ activity, clarifications, message, summary, model, actionsBelow, ...source }: Props) {
  const live = activity?.status === 'running';
  const [expanded, setExpanded] = useState(false);
  const entries = activity?.entries ?? [];
  const hasTimeline = entries.length > 0 || !!clarifications?.length;
  // A workspace action can update the session message without creating a model run.
  if (!activity && !hasTimeline && (!summary || actionsBelow)) return null;
  const { latest, compacted, lastGroup } = compactActivity(expanded ? [] : entries);

  return (
    <div className="code-run">
      <div className="code-run-heading">
        {activity && (
          <button
            type="button"
            className={'code-run-duration' + (live ? ' live' : '')}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {live && <span className="code-run-dot" />}
            <RunDuration activity={activity} />
            <DisclosureChevron open={expanded} />
          </button>
        )}
        {!actionsBelow && <Inspector activity={activity} clarifications={clarifications} model={model} summary={summary} {...source} />}
      </div>
      {live && !expanded && !latest?.operation && (
        <output className="code-live-text">
          <TurnText text={latest?.text || message || ''} />
        </output>
      )}
      {!expanded && lastGroup[0] && <ToolGroup key={lastGroup[0].id} items={lastGroup} {...source} />}
      {activity && hasTimeline && (
        <Timeline activity={activity} clarifications={clarifications} compact={!expanded} {...source} />
      )}
      {!activity && !!clarifications?.length && (
        <details>
          <summary>Questions</summary>
          {clarifications.map((reply, index) => (
            <Reply key={'clarification:' + index} id={'clarification:' + index} reply={reply} />
          ))}
        </details>
      )}
      {expanded && activity && !hasTimeline && (
        <small>{live ? message : 'No intermediate updates recorded.'}</small>
      )}
      {compacted && !expanded && (
        <div className="code-context-event" title={new Date(compacted.at).toLocaleString()}>
          {compacted.text}
        </div>
      )}
    </div>
  );
}
