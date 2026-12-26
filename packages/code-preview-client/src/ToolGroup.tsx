import { memo, useEffect, useId, useRef, useState } from 'react';
import type { CodeActivity, CodeActivityDetail, CodeClient, ContextUsage } from './CodeClient';
import './tool-group.css';

type Entry = CodeActivity['entries'][number];

export type ActivitySource = {
  api?: CodeClient;
  sessionId?: string;
  openFile?: (path: string) => void;
};

export function groupEntries(activity: CodeActivity) {
  const groups: Entry[][] = [];
  for (const item of activity.entries) {
    const last = groups.at(-1);
    if (item.kind === 'reasoning' && last?.[0].kind === 'reasoning') last.push(item);
    else if (item.operation && last?.[0].operation) last.push(item);
    else groups.push([item]);
  }
  return groups;
}

function describe(items: Entry[]) {
  const counts = new Map<string, number>();
  const running = items.some((item) => item.state === 'running');
  for (const item of items) {
    const label =
      item.operation === 'check'
        ? 'command'
        : item.operation === 'read'
          ? 'read'
          : item.operation === 'edit' || item.operation === 'create'
            ? 'edit'
            : 'step';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const failed = items.filter((item) => item.state === 'failed').length;
  return (
    [...counts].map(([name, count]) => count + ' ' + name + (count === 1 ? '' : 's')).join(' · ') +
    (running ? ' · Running' : '') +
    (failed ? ' · ' + failed + ' failed' : '')
  );
}

function caption(item: Entry) {
  const running = item.state === 'running';
  if (item.state === 'failed')
    return item.operation === 'check' ? 'Command failed' : item.operation + ' failed';
  if (item.state === 'stopped') return 'Stopped';
  switch (item.operation) {
    case 'read':
      return running ? 'Reading' : 'Read';
    case 'edit':
      return running ? 'Editing' : 'Edited';
    case 'create':
      return running ? 'Creating' : 'Created';
    case 'check':
      return running ? 'Running' : item.command ? 'Ran' : 'Ran checks';
    case 'list':
      return running ? 'Finding files' : 'Listed files';
    case 'diff':
      return running ? 'Reading changes' : 'Reviewed changes';
    case 'report':
      return running ? 'Preparing review' : 'Prepared review';
    case 'debug':
      return running ? 'Debugging' : 'Used debugger';
    default:
      return item.text;
  }
}

const Patch = memo(function Patch({ patch, single }: { patch: string; single: boolean }) {
  const [limit, setLimit] = useState(240);
  const lines = patch.replace(/\n$/, '').split('\n');
  let oldLine = 0,
    newLine = 0,
    started = false;
  return (
    <>
      <pre className="trace-patch" tabIndex={0} aria-label="Changes made in this edit">
        {lines.slice(0, limit).map((line, i) => {
          const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
          if (hunk) {
            started = true;
            oldLine = Number(hunk[1]);
            newLine = Number(hunk[2]);
            return (
              <span className="trace-hunk" key={i}>
                {line}
              </span>
            );
          }
          if (!started) return null;
          const add = line.startsWith('+'),
            remove = line.startsWith('-'),
            meta = line.startsWith('\\');
          return (
            <span key={i} className={'trace-line ' + (add ? 'trace-add' : remove ? 'trace-del' : '')}>
              {!single && <i aria-hidden="true">{!meta && !add && oldLine++}</i>}
              <i aria-hidden="true">{!meta && !remove && newLine++}</i>
              <span>{meta ? line : line[0]}</span>
              {!meta && <span>{line.slice(1)}</span>}
            </span>
          );
        })}
      </pre>
      {lines.length > limit && (
        <button type="button" onClick={() => setLimit(limit + 240)}>
          Show {Math.min(240, lines.length - limit)} more lines
        </button>
      )}
    </>
  );
});

function Detail({ item, api, sessionId }: ActivitySource & { item: Entry }) {
  const [value, set] = useState<CodeActivityDetail>();
  const [error, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [copied, copy] = useState('');
  useEffect(() => {
    if (!item.hasDetail || !item.id || !sessionId || !api) return;
    const request = new AbortController();
    fail(false);
    set(undefined);
    api
      .activityDetail(sessionId, item.id, request.signal)
      .then((response) => {
        if (!request.signal.aborted) set(response);
      })
      .catch(() => {
        if (!request.signal.aborted) fail(true);
      });
    return () => request.abort();
  }, [api, sessionId, item.id, item.hasDetail, attempt]);
  const content = value?.patch ?? value?.output;
  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      copy(label + ' copied');
    } catch {
      copy('Select text to copy manually');
    }
  };
  return (
    <div className="trace-detail">
      {item.command && (
        <div className="trace-command">
          <code>{item.command}</code>
          <button type="button" onClick={() => copyText(item.command!, 'Command')}>
            Copy command
          </button>
        </div>
      )}
      {error ? (
        <button type="button" onClick={() => retry(attempt + 1)}>
          Unable to load details · Retry
        </button>
      ) : item.hasDetail && !value ? (
        <span role="status">Loading…</span>
      ) : null}
      {value?.patch && <Patch patch={value.patch} single={item.operation === 'create'} />}
      {value?.output !== undefined && <pre tabIndex={0}>{value.output || 'No output'}</pre>}
      <div className="trace-meta">
        {value?.truncated && <span>Preview truncated</span>}
        <span role="status">{copied}</span>
        {content && (
          <button type="button" onClick={() => copyText(content, value?.patch ? 'Patch' : 'Output')}>
            {value?.patch ? 'Copy patch' : 'Copy output'}
          </button>
        )}
      </div>
    </div>
  );
}

function ToolIcon({ item }: { item: Entry }) {
  const path =
    item.operation === 'check'
      ? 'M2 2h12v12H2z M4 6l2 2-2 2m4 0h3'
      : item.operation === 'edit' || item.operation === 'create'
        ? 'M2 14l1-4 8-8 3 3-8 8-4 1zm7-10 3 3'
        : item.operation === 'read'
          ? 'M3 1.5h6l4 4v9H3z M9 1.5v4h4M6 9h4M6 11.5h4'
          : 'M2 4h12M2 8h9M2 12h6';
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

function ToolRow({ item, ...source }: ActivitySource & { item: Entry }) {
  const [open, expand] = useState(false);
  const expandable = !!(item.command || (source.sessionId && source.api && item.hasDetail));
  const label = caption(item);
  const title = [label, item.path || item.command].filter(Boolean).join(' ');
  const row = (
    <>
      <ToolIcon item={item} />
      <span className="trace-label">{label}</span>
      {(item.command || item.path) && <span className="trace-value">{item.path || item.command}</span>}
      {item.additions != null && <span className="trace-add">+{item.additions}</span>}
      {item.deletions != null && <span className="trace-del">−{item.deletions}</span>}
      {expandable && <span aria-hidden="true" className="trace-chevron" />}
    </>
  );
  return (
    <div className={'trace-row trace-' + item.state}>
      <div className="trace-heading">
        {expandable ? (
          <button
            className="trace-toggle"
            type="button"
            aria-expanded={open}
            aria-label={
              item.additions == null
                ? title
                : title + ', ' + item.additions + ' added, ' + item.deletions + ' removed'
            }
            onClick={() => expand(!open)}
            title={title}
          >
            {row}
          </button>
        ) : (
          <span className="trace-toggle" title={title}>
            {row}
          </span>
        )}
        {item.path && source.openFile && (
          <button
            type="button"
            title="Open current file"
            aria-label={'Open current file ' + item.path}
            onClick={() => source.openFile!(item.path!)}
          >
            ↗
          </button>
        )}
      </div>
      {expandable && open && <Detail item={item} {...source} />}
    </div>
  );
}

export function ToolGroup({ items, ...source }: ActivitySource & { items: Entry[] }) {
  const [open, expand] = useState(false);
  return (
    <div className="trace-group">
      <button type="button" className="trace-summary" onClick={() => expand(!open)} aria-expanded={open}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
          <rect x="1" y="2" width="14" height="12" rx="2" />
          <path d="m4 6 2 2-2 2m4 0h4" />
        </svg>
        {describe(items)}
        <span className="trace-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="trace-items">
          {items.map((item) => (
            <ToolRow key={item.id} item={item} {...source} />
          ))}
        </div>
      )}
    </div>
  );
}

export function contextLabel(usage?: ContextUsage) {
  if (!usage) return;
  const { inputTokens, windowTokens, reservedOutputTokens, usableTokens, accuracy } = usage;
  if (
    ![inputTokens, windowTokens, reservedOutputTokens, usableTokens].every(Number.isSafeInteger) ||
    inputTokens < 0 ||
    reservedOutputTokens < 0 ||
    usableTokens < 1 ||
    windowTokens - reservedOutputTokens !== usableTokens ||
    inputTokens > usableTokens ||
    (accuracy !== 'estimated' && accuracy !== 'measured') ||
    !Number.isFinite(Date.parse(usage.at))
  )
    return;
  const percent = Math.round((100 * inputTokens) / usableTokens);
  const shown =
    inputTokens > 0 && percent === 0 ? '<1' : percent === 100 && inputTokens < usableTokens ? '>99' : percent;
  return {
    percent,
    short: (accuracy === 'estimated' ? '≈' : '') + shown + '%',
    text: (accuracy === 'estimated' ? 'About ' : '') + shown + '% used',
    tokens: inputTokens.toLocaleString() + ' / ' + usableTokens.toLocaleString() + ' input tokens',
  };
}

export function ContextMeter({ usage }: { usage?: ContextUsage }) {
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const title = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const label = contextLabel(usage);
  useEffect(() => {
    if (!open) return;
    function place() {
      if (!button.current || !panel.current) return;
      const rect = button.current.getBoundingClientRect();
      const box = panel.current;
      const left = Math.max(
        10,
        Math.min(rect.right - box.offsetWidth + 12, innerWidth - box.offsetWidth - 10),
      );
      // Anchor above the whole control row when model and effort wrap on small screens.
      const row = button.current.closest('.composer-actions')?.getBoundingClientRect() ?? rect;
      const top = row.top - box.offsetHeight - 8;
      box.style.left = left + 'px';
      box.style.top =
        Math.max(10, top < 10 && row.bottom + box.offsetHeight + 8 < innerHeight ? row.bottom + 8 : top) +
        'px';
    }
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    const row = button.current?.closest('.composer-actions');
    if (row) observer.observe(row);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    place();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, usage?.at]);
  if (!label || !usage) return null;
  const caption = 'Context window · ' + label.text + ' · ' + label.tokens;
  return (
    <span className="trace-budget">
      <button
        type="button"
        aria-label={caption}
        title={caption}
        aria-haspopup="dialog"
        ref={button}
        popoverTarget={panelId}
      >
        <svg width="19" height="19" viewBox="0 0 20 20" fill="none" strokeWidth="2.4" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" stroke="currentColor" opacity=".32" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            stroke="currentColor"
            pathLength="100"
            strokeDasharray={(100 * usage.inputTokens) / usage.usableTokens + ' 100'}
            strokeLinecap={usage.inputTokens ? 'round' : 'butt'}
            transform="rotate(-90 10 10)"
          />
        </svg>
        <span aria-hidden="true">{label.short}</span>
      </button>
      <div
        id={panelId}
        popover="auto"
        role="dialog"
        ref={panel}
        aria-labelledby={title}
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        <strong id={title}>Context window</strong>
        <button
          type="button"
          aria-label="Close context window"
          popoverTarget={panelId}
          popoverTargetAction="hide"
        >
          ×
        </button>
        <p>
          {label.text} · {label.tokens}
        </p>
        <progress value={usage.inputTokens} max={usage.usableTokens} aria-label="Input tokens used" />
        <p>
          {usage.windowTokens.toLocaleString()} total · {usage.reservedOutputTokens.toLocaleString()} reserved
          for output
        </p>
        <small>
          {usage.accuracy === 'estimated' ? 'Estimated' : 'Measured'} input budget at{' '}
          {new Date(usage.at).toLocaleTimeString()}. The last prepared request includes instructions, tools
          and any compaction allowance. Unsent edits are excluded.
        </small>
      </div>
    </span>
  );
}
