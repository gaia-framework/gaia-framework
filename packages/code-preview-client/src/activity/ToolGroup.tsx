import { scrollRegion } from '../accessibility/scrollRegion';
import { occurrenceKeys } from '../occurrenceKeys';
import { memo, useEffect, useState } from 'react';
import type { CodeActivity, CodeActivityDetail, CodeClient } from '../CodeClient';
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

function toolCategory(operation: Entry['operation']) {
  if (operation === 'check') return 'command';
  if (operation === 'read') return 'read';
  if (operation === 'edit' || operation === 'create') return 'edit';
  return 'step';
}

function describe(items: Entry[]) {
  const counts = new Map<string, number>();
  const running = items.some((item) => item.state === 'running');
  for (const item of items) {
    const label = toolCategory(item.operation);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const failed = items.filter((item) => item.state === 'failed').length;
  return (
    [...counts].map(([name, count]) => count + ' ' + name + (count === 1 ? '' : 's')).join(' · ') +
    (running ? ' · Running' : '') +
    (failed ? ' · ' + failed + ' failed' : '')
  );
}

const operationLabels = new Map([
  ['read', ['Reading', 'Read']],
  ['edit', ['Editing', 'Edited']],
  ['create', ['Creating', 'Created']],
  ['list', ['Finding files', 'Listed files']],
  ['diff', ['Reading changes', 'Reviewed changes']],
  ['report', ['Preparing review', 'Prepared review']],
  ['debug', ['Debugging', 'Used debugger']],
]);

function caption(item: Entry) {
  const running = item.state === 'running';
  if (item.state === 'failed')
    return item.operation === 'check' ? 'Command failed' : item.operation + ' failed';
  if (item.state === 'stopped') return 'Stopped';
  if (item.operation === 'check') {
    if (running) return 'Running';
    return item.command ? 'Ran' : 'Ran checks';
  }
  const labels = operationLabels.get(item.operation ?? '');
  return labels?.[running ? 0 : 1] ?? item.text;
}

const Patch = memo(function Patch({ patch, single }: { patch: string; single: boolean }) {
  const [limit, setLimit] = useState(240);
  const lines = patch.replace(/\n$/, '').split('\n');
  const lineKey = occurrenceKeys();
  let oldLine = 0,
    newLine = 0,
    started = false;
  return (
    <>
      <pre className="trace-patch" ref={scrollRegion} aria-label="Changes made in this edit">
        {lines.slice(0, limit).map((line) => {
          const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
          if (hunk) {
            started = true;
            oldLine = Number(hunk[1]);
            newLine = Number(hunk[2]);
            return (
              <span className="trace-hunk" key={lineKey(line)}>
                {line}
              </span>
            );
          }
          if (!started) return null;
          const add = line.startsWith('+'),
            remove = line.startsWith('-'),
            meta = line.startsWith('\\');
          const change = remove ? 'trace-del' : '';
          return (
            <span key={lineKey(line)} className={'trace-line ' + (add ? 'trace-add' : change)}>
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

function Detail({ item, api, sessionId }: Readonly<Pick<ActivitySource, 'api' | 'sessionId'> & { item: Entry }>) {
  const [value, setValue] = useState<CodeActivityDetail>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!item.hasDetail || !item.id || !sessionId || !api) return;
    const request = new AbortController();
    setError(false);
    setValue(undefined);
    api
      .activityDetail(sessionId, item.id, request.signal)
      .then((response) => {
        if (!request.signal.aborted) setValue(response);
      })
      .catch(() => {
        if (!request.signal.aborted) setError(true);
      });
    return () => request.abort();
  }, [api, sessionId, item.id, item.hasDetail, attempt]);
  const content = value?.patch ?? value?.output;
  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label + ' copied');
    } catch {
      setCopied('Select text to copy manually');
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
      {error && (
        <button type="button" onClick={() => setAttempt(attempt + 1)}>
          Unable to load details · Retry
        </button>
      )}
      {!error && item.hasDetail && !value && <output>Loading…</output>}
      {value?.patch && <Patch patch={value.patch} single={item.operation === 'create'} />}
      {value?.output !== undefined && <pre ref={scrollRegion}>{value.output || 'No output'}</pre>}
      <div className="trace-meta">
        {value?.truncated && <span>Preview truncated</span>}
        <output>{copied}</output>
        {content && (
          <button type="button" onClick={() => copyText(content, value?.patch ? 'Patch' : 'Output')}>
            {value?.patch ? 'Copy patch' : 'Copy output'}
          </button>
        )}
      </div>
    </div>
  );
}

const iconPaths = {
  command: 'M2 2h12v12H2z M4 6l2 2-2 2m4 0h3',
  edit: 'M2 14l1-4 8-8 3 3-8 8-4 1zm7-10 3 3',
  read: 'M3 1.5h6l4 4v9H3z M9 1.5v4h4M6 9h4M6 11.5h4',
  step: 'M2 4h12M2 8h9M2 12h6',
};

function ToolIcon({ item }: Readonly<{ item: Entry }>) {
  const path = iconPaths[toolCategory(item.operation)];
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
  const [open, setOpen] = useState(false);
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
            onClick={() => setOpen(!open)}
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
  const [open, setOpen] = useState(false);
  return (
    <div className="trace-group">
      <button type="button" className="trace-summary" onClick={() => setOpen(!open)} aria-expanded={open}>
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
