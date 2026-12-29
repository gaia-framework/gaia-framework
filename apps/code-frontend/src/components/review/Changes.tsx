import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FiChevronsDown,
  FiChevronsUp,
  FiRefreshCw,
  FiSidebar,
  FiMoreHorizontal,
  FiFileText,
  FiChevronDown,
  FiChevronRight,
  FiMessageSquare,
  FiExternalLink,
  FiPlus,
  FiMinus,
} from 'react-icons/fi';
import {
  parseDiff,
  patchDownload,
  alignLines,
  changedWords,
  type CodeClient,
  type CodeEvidence,
  type CodeSession,
  type DiffLine,
  type Patch,
  type Scope,
} from '@gaia-framework/code-preview-client';
import { CopyPath } from '../../preview/CopyText';

const scopes: Record<Scope, string> = {
  branch: 'Branch',
  last: 'Last turn',
  uncommitted: 'Uncommitted',
  unstaged: 'Unstaged',
  staged: 'Staged',
  committed: 'Committed',
};
const defaults = { split: false, wrap: true, words: true, whitespace: false, imports: false };
const labels = {
  split: 'Side by side',
  wrap: 'Word wrap',
  words: 'Highlight changed words',
  whitespace: 'Hide whitespace-only edits',
  imports: 'Hide import lines',
};

type Options = typeof defaults;

function Text({ line, words }: { line: DiffLine; words: boolean }) {
  if (!words || !line.partner || line.text.length > 4096 || line.partner.length > 4096)
    return <>{line.text}</>;
  const [before, change, after] = changedWords(line.text, line.partner);
  return (
    <>
      {before}
      <mark>{change}</mark>
      {after}
    </>
  );
}

export function Lines({
  file,
  options,
  comment,
  region,
}: {
  file: Patch;
  options: Options;
  comment?: (n: number) => void;
  region?: { label: string; select: (header: string) => void };
}) {
  function heading(text: string) {
    const range = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(text)?.[0];
    if (!region || !range) return text;
    return (
      <div className="change-range">
        <span>{text}</span>
        <button
          type="button"
          aria-label={region.label + ' ' + range + ' in ' + file.path}
          onClick={() => region.select(range)}
        >
          {region.label}
        </button>
      </div>
    );
  }
  const { wrap, words, whitespace, imports } = options;
  function hidden(line: DiffLine) {
    return (
      (whitespace &&
        line.partner !== undefined &&
        line.text.replace(/\s/g, '') === line.partner.replace(/\s/g, '')) ||
      (imports && /^\s*(import |from \S+ import |using |#include )/.test(line.text))
    );
  }
  function cell(line: DiffLine | undefined, before = false) {
    if (!line || hidden(line)) return <div className="absent" />;
    const n = before ? line.old : line.next;
    return (
      <div className={'line ' + line.kind}>
        {!before && comment && n ? (
          <button title={'Comment on line ' + n} onClick={() => comment(n)}>
            {n}
            <FiMessageSquare />
          </button>
        ) : (
          <span>{n}</span>
        )}
        <code>
          <Text line={line} words={words} />
        </code>
      </div>
    );
  }
  const single = file.status === 'A' || file.status === 'D';
  if (!single && options.split && file.lines.length)
    return (
      <div
        className={'source-lines split' + (wrap ? ' wrap' : '')}
        tabIndex={wrap ? undefined : 0}
        role="group"
        aria-label={'Side by side changes in ' + file.path}
      >
        <div className="split-grid">
          {alignLines(file.lines).map(({ before, after, header }, index) =>
            header !== undefined ? (
              <div key={index} className="hunk">
                {heading(header)}
              </div>
            ) : (
              <div className="pair-lines" key={index}>
                {cell(before, true)}
                {cell(after)}
              </div>
            ),
          )}
        </div>
      </div>
    );
  return (
    <div
      className={'source-lines' + (single ? ' single-gutter' : '') + (wrap ? ' wrap' : '')}
      tabIndex={wrap ? undefined : 0}
      role="group"
      aria-label={'Changes in ' + file.path}
    >
      {!file.lines.length && (
        <p>
          {file.raw
            ? 'File metadata changed.'
            : 'Preview omitted. Review the complete file before committing.'}
        </p>
      )}
      {file.lines.map((line, i) => {
        if (line.kind === 'hunk' || line.kind === 'note')
          return (
            <div key={i} className="hunk">
              {heading(line.text)}
            </div>
          );
        if (hidden(line)) return null;
        return (
          <div key={i} className={'line ' + line.kind}>
            {file.status !== 'A' && <span>{line.old}</span>}
            {file.status === 'D' ? null : comment && line.next ? (
              <button title={'Comment on line ' + line.next} onClick={() => comment(line.next!)}>
                {line.next}
                <FiMessageSquare />
              </button>
            ) : (
              <span>{line.next}</span>
            )}
            <span className="marker">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
            <code>
              <Text line={line} words={words} />
            </code>
          </div>
        );
      })}
    </div>
  );
}

export function FileChanges({ file }: { file: Patch }) {
  return <Lines file={file} options={defaults} />;
}

export function Stats({ files }: { files: Patch[] }) {
  return (
    <span className="counts">
      <b>+{files.reduce((n, f) => n + f.added, 0)}</b> <b>−{files.reduce((n, f) => n + f.removed, 0)}</b>
    </span>
  );
}

function FileTree({ files, jump }: { files: Patch[]; jump: (file: Patch) => void }) {
  const [search, filter] = useState('');
  const groups = new Map<string, Patch[]>();
  for (const f of files.filter((f) => f.path.toLowerCase().includes(search.toLowerCase()))) {
    const group = f.path.substring(0, f.path.lastIndexOf('/')) || 'Repository';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(f);
  }
  return (
    <nav aria-label="Changed files" className="changed-tree">
      <strong>Changed files</strong>
      <input
        type="search"
        aria-label="Filter changed files"
        placeholder="Filter files"
        value={search}
        onChange={(e) => filter(e.target.value)}
      />
      {Array.from(groups, ([name, items]) => (
        <details key={name} open>
          <summary>{name}</summary>
          {items.map((f) => (
            <button title={f.path} key={f.path} onClick={() => jump(f)}>
              <span>{f.path.split('/').pop()}</span>
              <Stats files={[f]} />
            </button>
          ))}
        </details>
      ))}
      {!groups.size && 'No matches'}
    </nav>
  );
}

interface Props {
  visible: boolean;
  branch: Patch[];
  api: CodeClient;
  session: CodeSession;
  scoped: boolean;
  ranges?: boolean;
  edit: boolean;
  ready: boolean;
  refresh: () => void;
  open: (path: string) => void;
  hunks?: boolean;
  stage: (action: string, path: string, hunk?: string) => void;
  comment: (path: string, line?: number) => void;
}

export function Changes({
  visible,
  branch,
  api,
  session,
  scoped,
  ranges,
  edit,
  ready,
  refresh,
  open,
  stage,
  comment,
  hunks,
}: Props) {
  const [selection, choose] = useState<Scope | 'range'>('branch'),
    [tree, toggle] = useState(false),
    [settings, setOptions] = useState<Options>(defaults),
    [menu, show] = useState(false);
  const [expanded, expand] = useState<Set<string>>(),
    [revision, reload] = useState(0);
  const review = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const position = useRef({ top: 0, left: 0 });
  useLayoutEffect(() => {
    const current = scroll.current;
    if (!current || !visible) return;
    current.scrollTo(position.current.left, position.current.top);
  }, [visible]);
  const treeButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (tree) review.current?.querySelector<HTMLInputElement>('.changed-tree input')?.focus();
  }, [tree]);
  const [result, set] = useState<{ key: string; data?: CodeEvidence; error?: string }>();
  const revisions = [
    ...new Set(
      [
        session.review?.base,
        ...(session.checkpoints ?? []),
        session.commitSha,
        session.review?.revision,
      ].filter((v): v is string => !!v),
    ),
  ];
  const [start, setStart] = useState(''),
    [end, setEnd] = useState('');
  const from = revisions.includes(start) ? start : revisions[0];
  const to = end !== from && revisions.includes(end) ? end : [...revisions].reverse().find((r) => r !== from);
  // Older servers do not report the snapshot flag. Check-only tasks have no agent turns.
  const hasLastTurn = session.hasLastTurn ?? session.history?.length !== 0;
  const scope = selection === 'last' && !hasLastTurn ? 'branch' : selection;
  const key = [session.id, scope, session.version, revision, from, to].join(':');
  const compare = scoped && scope !== 'branch';
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!visible || !compare || current || session.state !== 'review') return;
    const c = new AbortController();
    if (scope === 'range' && (!ranges || !to || !from)) return;
    (scope === 'range'
      ? api.range(session.id, from, to!, c.signal)
      : api.compare(session.id, scope, c.signal)
    )
      .then((data) => {
        if (!c.signal.aborted) set({ key, data });
      })
      .catch((error) => {
        if (!c.signal.aborted)
          set({
            key,
            error:
              error.status === 404
                ? 'This earlier session has no turn snapshot.'
                : 'Unable to compare. Refresh to try again.',
          });
      });
    return () => c.abort();
  }, [visible, current, key, api, session.id, session.state, scope, compare, from, to, ranges]);
  const evidence = compare ? current?.data : session.review;
  const files = useMemo(() => (compare ? parseDiff(evidence) : branch), [compare, evidence, branch]);
  const download = useMemo(
    () => (visible && menu ? patchDownload(evidence, scope) : undefined),
    [visible, menu, evidence, scope],
  );
  const isOpen = (f: Patch) => (expanded ? expanded.has(f.path) : files.length <= 4);
  const all = files.every(isOpen);
  function change(f: Patch, value: boolean) {
    const next = new Set(files.filter(isOpen).map((x) => x.path));
    if (value) next.add(f.path);
    else next.delete(f.path);
    expand(next);
  }
  function jump(f: Patch) {
    change(f, true);
    const sidebar = review.current?.querySelector('.changed-tree');
    if (sidebar && getComputedStyle(sidebar).position === 'absolute') toggle(false);
    requestAnimationFrame(() => {
      const patch = document.getElementById('patch-' + files.indexOf(f));
      patch?.scrollIntoView({ block: 'start' });
      patch?.querySelector<HTMLButtonElement>('.file-toggle')?.focus({ preventScroll: true });
    });
  }
  return (
    <div
      className="review"
      role="group"
      aria-label="Review changes"
      ref={review}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        const inTree = tree && (
          event.target === treeButton.current ||
          (event.target instanceof Element && event.target.closest('.changed-tree'))
        );
        if (menu && !inTree) {
          event.stopPropagation();
          show(false);
          settingsButton.current?.focus();
        } else if (tree) {
          event.stopPropagation();
          toggle(false);
          treeButton.current?.focus();
        }
      }}
    >
      {scope === 'range' && (
        <div className="diff-tools">
          <label>
            From{' '}
            <select value={from} onChange={(e) => setStart(e.target.value)}>
              {revisions.map((r) => (
                <option key={r} value={r}>
                  {r.slice(0, 10)}
                </option>
              ))}
            </select>
          </label>
          <label>
            To{' '}
            <select value={to} onChange={(e) => setEnd(e.target.value)}>
              {revisions
                .filter((r) => r !== from)
                .map((r) => (
                  <option key={r} value={r}>
                    {r.slice(0, 10)}
                  </option>
                ))}
            </select>
          </label>
          <button
            disabled={!to}
            onClick={() => {
              setStart(to!);
              setEnd(from);
            }}
          >
            Swap
          </button>
        </div>
      )}
      <div className="diff-tools">
        {scoped ? (
          <select
            disabled={session.state !== 'review'}
            aria-label="Compare changes"
            value={scope}
            onChange={(e) => {
              choose(e.target.value as Scope | 'range');
              expand(undefined);
            }}
          >
            {ranges && revisions.length >= 2 && <option value="range">Revision range</option>}
            {Object.entries(scopes).map(([value, name]) => (
              <option value={value} key={value} disabled={value === 'last' && !hasLastTurn}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <strong>Branch</strong>
        )}
        {evidence && <Stats files={files} />}
        <div className="spacer" />
        <button
          title="Refresh changes"
          onClick={() => {
            reload((n) => n + 1);
            refresh();
          }}
        >
          <FiRefreshCw />
        </button>
        <button
          disabled={!files.length}
          title={all ? 'Collapse all diffs' : 'Expand all diffs'}
          onClick={() => expand(new Set(all ? [] : files.map((f) => f.path)))}
        >
          {all ? <FiChevronsUp /> : <FiChevronsDown />}
        </button>
        <button ref={settingsButton} title="Diff settings" aria-expanded={menu} onClick={() => show(!menu)}>
          <FiMoreHorizontal />
        </button>
        <button
          ref={treeButton}
          title={tree ? 'Hide files' : 'Show files'}
          aria-expanded={tree}
          onClick={() => toggle(!tree)}
        >
          <FiSidebar />
        </button>
      </div>
      {menu && (
        <div className="diff-options">
          {download && session.state === 'review' && (
            <a {...download} title="Includes every line in this comparison, regardless of display filters">
              Download patch
            </a>
          )}
          {(Object.keys(labels) as (keyof Options)[]).map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={settings[k]}
                onChange={() => setOptions({ ...settings, [k]: !settings[k] })}
              />
              {labels[k]}
            </label>
          ))}
        </div>
      )}
      {evidence?.truncated && (
        <p role="status">Partial preview · Totals only include displayed patch data.</p>
      )}
      {(settings.imports || settings.whitespace) && (
        <button
          className="reset-filter"
          onClick={() => setOptions({ ...settings, imports: false, whitespace: false })}
        >
          Lines filtered · Show all
        </button>
      )}
      <div className="diff-body">
        <div
          className="diff-scroll"
          ref={scroll}
          onScroll={(event) => {
            if (!visible) return;
            const { scrollTop: top, scrollLeft: left } = event.currentTarget;
            position.current = { top, left };
          }}
        >
          {!files.length && (
            <p role="status">
              {session.state !== 'review'
                ? 'Waiting for a review snapshot…'
                : compare && !evidence
                  ? current?.error || 'Comparing…'
                  : 'No changes in this view.'}
            </p>
          )}
          {visible &&
            files.map((file, i) => {
              const { path, status } = file;
              const writable = edit && ready;
              const annotate =
                ready &&
                evidence?.revision === session.review?.revision &&
                ['last', 'branch', 'uncommitted', 'unstaged'].includes(scope) &&
                session.review?.files?.some((f) => f.path === path);
              return (
                <section className="patch-file" id={'patch-' + i} key={path}>
                  <div className="file-heading">
                    <button
                      className="file-toggle"
                      aria-expanded={isOpen(file)}
                      title={path}
                      onClick={() => change(file, !isOpen(file))}
                    >
                      {isOpen(file) ? <FiChevronDown /> : <FiChevronRight />}
                      <FiFileText />
                      <span>
                        {file.previous && file.previous + ' → '}
                        {path}
                      </span>
                    </button>
                    <Stats files={[file]} />
                    <CopyPath path={path} />
                    {annotate && (
                      <button title={'Comment on ' + path} onClick={() => comment(path)}>
                        <FiMessageSquare />
                      </button>
                    )}
                    {writable && scoped && ['staged', 'unstaged'].includes(scope) && (
                      <button
                        title={(scope === 'staged' ? 'Unstage ' : 'Stage ') + path}
                        onClick={() => stage(scope === 'staged' ? 'unstage' : 'stage', path)}
                      >
                        {scope === 'staged' ? <FiMinus /> : <FiPlus />}
                      </button>
                    )}
                    {writable &&
                      !status.startsWith('D') &&
                      scope !== 'committed' &&
                      scope !== 'staged' &&
                      scope !== 'range' && (
                        <button title={'Open ' + path} onClick={() => open(path)}>
                          <FiExternalLink />
                        </button>
                      )}
                  </div>
                  {isOpen(file) && (
                    <Lines
                      file={file}
                      options={settings}
                      region={
                        hunks &&
                        writable &&
                        status === 'M' &&
                        (scope === 'staged' || scope === 'unstaged') &&
                        !settings.imports &&
                        !settings.whitespace &&
                        evidence?.base &&
                        !evidence.truncated &&
                        !/^(old mode |new mode )/m.test(file.raw) &&
                        !file.raw.includes('\uFFFD')
                          ? {
                              label: scope === 'staged' ? 'Unstage hunk' : 'Stage hunk',
                              select: (range) =>
                                stage(
                                  scope === 'staged' ? 'unstageHunk' : 'stageHunk',
                                  path,
                                  [evidence.base, evidence.revision, range].join(':'),
                                ),
                            }
                          : undefined
                      }
                      comment={annotate ? (n) => comment(path, n) : undefined}
                    />
                  )}
                </section>
              );
            })}
        </div>
        {tree && <FileTree files={files} jump={jump} />}
      </div>
    </div>
  );
}
