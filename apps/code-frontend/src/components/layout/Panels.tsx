import { occurrenceKeys, scrollRegion } from '@gaia-framework/code-preview-client/react';
import { type ReactNode, useEffect, useId, useRef, useState, type KeyboardEvent as ButtonKeyEvent } from 'react';
import {
  FiPlus,
  FiX,
  FiMinimize2,
  FiMaximize2,
  FiFileText,
  FiClipboard,
  FiXCircle,
  FiAlertCircle,
  FiCheckCircle,
  FiPlay,
  FiFolder,
  FiTerminal,
  FiGlobe,
  FiMessageCircle,
  FiArrowUp,
  FiCode,
  FiBookOpen,
  FiUsers,
} from 'react-icons/fi';
import type { CodeClient, CodeSession, Discussion } from '@gaia-framework/code-preview-client';
import { failuresFirst } from '../review/verification';
import { checkAction } from '../review/actions';
import { modified } from '../../state/drafts';
import { previewKind } from '../../preview/links';
import type { FileModel } from '../editor/Buffers';

const icons = {
  Changes: FiFileText,
  Files: FiFolder,
  Checks: FiClipboard,
  Terminal: FiTerminal,
  Browser: FiGlobe,
  Agents: FiUsers,
  'Side chat': FiMessageCircle,
};

export type Pane = keyof typeof icons;

type TabsProps = {
  pane: Pane;
  open: Pane[];
  update: (value: Pane[]) => void;
  focus: boolean;
  interactive: boolean;
  terminal?: boolean;
  browser?: boolean;
  chat: boolean;
  agents?: boolean;
  inspect: (p?: Pane) => void;
  expand: (v: boolean) => void;
  files: FileModel;
  busy: boolean;
};

function fileName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

function fileLabels(files: FileModel['buffers']) {
  const names = new Map<string, number>();
  for (const { file } of files) {
    const name = fileName(file.path);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return (path: string) => {
    const name = fileName(path);
    return names.get(name) === 1 ? name : path;
  };
}

type OpenFilesProps = Pick<TabsProps, 'busy'> & {
  current?: string;
  buffers: FileModel['buffers'];
  select: (path: string) => void;
};

function OpenFiles({ current, buffers, busy, select }: OpenFilesProps) {
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const matches = query ? buffers.filter(({ file }) => file.path.toLowerCase().includes(query)) : buffers;
  return (
    <>
      <div className="open-file-filter">
        <small>Open files · {buffers.length}</small>
        {buffers.length > 1 && (
          <input
            type="search"
            value={filter}
            aria-label="Filter open files"
            placeholder="Find an open file"
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              // Returning focus to the + button must not activate it again.
              event.preventDefault();
              if (matches.length && !busy) select(matches[0].file.path);
            }}
          />
        )}
      </div>
      {!matches.length && <small><output>No matching files</output></small>}
      {matches.map((item) => {
        const path = item.file.path;
        return (
          <button
            key={path}
            disabled={busy}
            aria-pressed={current === path}
            title={path}
            aria-label={path + (modified(item) ? ' · Unsaved' : '')}
            onClick={() => select(path)}
          >
            <FiFileText />
            <span dir="rtl">
              <bdi>{path}</bdi>
            </span>
            {modified(item) && <i aria-hidden="true" className="unsaved" />}
          </button>
        );
      })}
    </>
  );
}

export function Tabs({
  pane,
  open,
  update,
  focus,
  interactive,
  terminal = true,
  browser = false,
  chat,
  agents,
  inspect,
  expand,
  files,
  busy,
}: Readonly<TabsProps>) {
  const [menu, setMenu] = useState(false);
  const allowed = (Object.keys(icons) as Pane[]).filter((p) => {
    if (p === 'Browser') return interactive && browser;
    if (p === 'Agents') return !!agents;
    if (p === 'Terminal') return interactive && terminal;
    if (p === 'Side chat') return chat;
    return interactive || p !== 'Files';
  });
  const active = Array.from(new Set([...open, pane])).filter((p) => allowed.includes(p));
  const file = pane === 'Files' ? files.current?.file.path : undefined;
  const label = fileLabels(files.buffers);
  const showPane = (value: Pane) => {
    if (value === 'Files') files.select(undefined);
    inspect(value);
  };
  const current = useRef<HTMLDivElement>(null);
  const menuDescription = useId();
  const strip = useRef<HTMLFieldSetElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLFieldSetElement>(null);

  function restoreTabFocus() {
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        current.current?.querySelector('button')?.focus({ preventScroll: true });
      }
    });
  }

  useEffect(() => {
    setMenu(false);
  }, [pane]);
  useEffect(() => {
    const bar = strip.current;
    const activeTab = current.current;
    if (!bar || !activeTab) return;
    const reveal = () => {
      const tab = activeTab.getBoundingClientRect();
      const bounds = bar.getBoundingClientRect();
      if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right) bar.scrollLeft += tab.right - bounds.right;
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(bar);
    resize.observe(activeTab);
    reveal();
    return () => resize.disconnect();
  }, [pane, file, files.buffers.length]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        !popup.current?.contains(event.target) &&
        !menuButton.current?.contains(event.target)
      ) {
        setMenu(false);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    popup.current?.querySelector('button')?.focus();
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [menu]);
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        if (menu) {
          setMenu(false);
          menuButton.current?.focus();
        } else expand(false);
      }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [menu, expand]);
  function navigateTabs(event: ButtonKeyEvent<HTMLButtonElement>) {
    const bar = strip.current;
    if (!bar) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(
      bar.querySelectorAll<HTMLButtonElement>('button[aria-pressed]:enabled'),
    );
    const index = buttons.indexOf(event.currentTarget);
    if (index < 0) return;
    event.preventDefault();
    const distance = event.key === 'ArrowRight' ? 1 : -1;
    const nextTabIndex = () => {
      if (event.key === 'Home') return 0;
      if (event.key === 'End') return buttons.length - 1;
      return (index + distance + buttons.length) % buttons.length;
    };

    const next = nextTabIndex();
    buttons[next].focus();
    buttons[next].click();
  }

  return (
    <header className="tabs">
      <fieldset
        className="tab-strip"
        ref={strip}
        aria-label="Open workspace tabs"
      >
        {active.map((p) => {
          const Icon = icons[p];
          const selected = p === pane && !file;
          return (
            <div key={p} ref={selected ? current : undefined} className={selected ? 'current' : ''}>
              <button aria-pressed={selected} onKeyDown={navigateTabs} onClick={() => showPane(p)}>
                <Icon />
                <span>{p}</span>
              </button>
              {(p !== 'Files' || !files.buffers.length) && (
                <button
                  title={'Close ' + p}
                  onClick={() => {
                    const keep = active.filter((t) => t !== p);
                    update(keep);
                    if (p === pane) inspect(keep[active.indexOf(p)] ?? keep.at(-1));
                    restoreTabFocus();
                  }}
                >
                  <FiX />
                </button>
              )}
            </div>
          );
        })}
        {interactive &&
          files.buffers.map((item) => {
            const path = item.file.path;
            const activeFile = path === file;
            const kind = previewKind(path);
            const documentIcon = () => {
              if (kind === 'markdown') return FiBookOpen;
              if (kind === 'html') return FiCode;
              return FiFileText;
            };

            const Icon = documentIcon();
            return (
              <div
                key={'file:' + path}
                ref={activeFile ? current : undefined}
                className={activeFile ? 'current' : ''}
              >
                <button
                  disabled={busy}
                  title={path}
                  aria-label={path + (modified(item) ? ' · Unsaved' : '')}
                  aria-pressed={activeFile}
                  onKeyDown={navigateTabs}
                  onClick={() => {
                    files.select(path);
                    inspect('Files');
                  }}
                >
                  <Icon />
                  <span>{label(path)}</span>
                  {modified(item) && <i className="unsaved" />}
                </button>
                <button
                  disabled={busy}
                  title={'Close ' + path}
                  onClick={() => {
                    files.close(item);
                    restoreTabFocus();
                  }}
                >
                  <FiX />
                </button>
              </div>
            );
          })}
      </fieldset>
      <span id={menuDescription} hidden>Open a tool or switch files</span>
      <button
        ref={menuButton}
        title="New tab"
        aria-describedby={menuDescription}
        aria-expanded={menu}
        onClick={() => setMenu(!menu)}
      >
        <FiPlus />
      </button>
      <div className="spacer" />
      <button
        className="focus"
        title={focus ? 'Exit full view' : 'Enter full view'}
        onClick={() => expand(!focus)}
      >
        {focus ? <FiMinimize2 /> : <FiMaximize2 />}
      </button>
      <button title="Close panel" onClick={() => inspect()}>
        <FiX />
      </button>
      {menu && (
        <fieldset className="new-tab" ref={popup} aria-label="Open tab">
          {allowed.map((p) => {
            const Icon = icons[p];
            return (
              <button
                key={p}
                aria-pressed={p === pane && !file}
                onClick={() => {
                  setMenu(false);
                  menuButton.current?.focus();
                  showPane(p);
                }}
              >
                <Icon />
                {p}
              </button>
            );
          })}
          {interactive && !!files.buffers.length && (
            <OpenFiles
              current={file}
              buffers={files.buffers}
              busy={busy}
              select={(path) => {
                setMenu(false);
                menuButton.current?.focus();
                files.select(path);
                inspect('Files');
              }}
            />
          )}
        </fieldset>
      )}
    </header>
  );
}

const reportIcons = { passed: FiCheckCircle, failed: FiXCircle, unknown: FiAlertCircle };

type CheckReportsProps = {
  review: CodeSession['review'];
  current: boolean;
  dismiss: () => void;
  run?: () => void;
};

export function CheckReports({ review, current, dismiss, run }: Readonly<CheckReportsProps>): ReactNode {
  const runButton = run && (
    <button type="button" onClick={run}>
      <FiPlay aria-hidden /> {checkAction(!!review?.checks.length)}
    </button>
  );
  if (!review?.checks.length) {
    return (
      <div className="report">
        <strong>{review ? 'No results for this revision' : 'Waiting for a review snapshot'}</strong>
        <small>Checks run the verification command approved for this repository.</small>
        {runButton ?? <button onClick={dismiss}>Back to task</button>}
      </div>
    );
  }
  const checkKey = occurrenceKeys();
  const reports = failuresFirst(review.checks).map((check) => {
    const Icon = reportIcons[check.status];
    return (
      <section className="report" key={checkKey(check.name)}>
        <div className="report-heading">
          <strong data-result={check.status}>
            <Icon /> {check.status}
          </strong>
          <small>Revision {review.revision.slice(0, 9)}</small>
        </div>
        <code>{check.name}</code>
        <section aria-label={'Check output for ' + check.name}>
          <pre ref={scrollRegion}>
            {check.output || 'No output recorded.'}
          </pre>
        </section>
      </section>
    );
  });
  return (
    <>
      <div className="check-actions">
        <strong>{current ? 'Workspace checks' : 'Saved check results'}</strong>
        {runButton}
      </div>
      {reports}
    </>
  );
}

export function SideChat({ api, id, visible }: Readonly<{ api: CodeClient; id: string; visible: boolean }>) {
  const [data, setData] = useState<Discussion>(),
    [error, setError] = useState(''),
    [text, setText] = useState(''),
    [pending, setPending] = useState('');
  const last = useRef<{ question: string; requestId: string }>(undefined),
    bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible || data) return;
    let alive = true;
    api
      .discussion(id)
      .then((d) => {
        if (alive) setData(d);
      })
      .catch(() => {
        if (alive) setError('Could not load side chat.');
      });
    return () => {
      alive = false;
    };
  }, [api, id, visible, data]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [data, pending, visible]);
  async function send() {
    const question = text.trim();
    if (pending || !question) return;
    if (last.current?.question !== question) last.current = { question, requestId: crypto.randomUUID() };
    setError('');
    setPending(question);
    setText('');
    try {
      setData(await api.discussion(id, last.current));
      last.current = undefined;
    } catch (error) {
      setText(question);
      setError(
        (error as { status?: number }).status === 422
          ? 'This tool needs approval. Ask in the main task to review the request.'
          : 'No answer received. Check this discussion before asking again.',
      );
    } finally {
      setPending('');
    }
  }
  if (!visible) return null;
  const messageKey = occurrenceKeys();
  return (
    <div className="side-chat">
      <div className="replies">
        <h3>
          <FiMessageCircle /> Side chat
        </h3>
        <small>Ask about this checkout. Side chat can read files but cannot edit them or run commands.</small>
        {data?.messages.map((m) => (
          <div key={messageKey(m.question)}>
            <div className="ask">{m.question}</div>
            <div className="reply">{m.answer}</div>
          </div>
        ))}
        {pending && (
          <>
            <div className="ask">{pending}</div>
            <small><output>Inspecting the checkout…</output></small>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div ref={bottom} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          aria-label="Side question"
          placeholder="Ask a follow-up"
          rows={2}
          disabled={!!pending}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="submit" title="Send question" className="primary" disabled={!data || !text.trim() || !!pending}>
          <FiArrowUp />
        </button>
      </form>
    </div>
  );
}
