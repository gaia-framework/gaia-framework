import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useEffect, useRef, useState } from 'react';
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
      {!matches.length && <small role="status">No matching files</small>}
      {matches.map((item) => {
        const path = item.file.path;
        return (
          <button
            key={path}
            disabled={busy}
            aria-pressed={current === path}
            title={path}
            onClick={() => select(path)}
          >
            <FiFileText />
            <span dir="rtl">
              <bdi>{path}</bdi>
            </span>
            {modified(item) && <i aria-label="Unsaved" role="img" className="unsaved" />}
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
}: TabsProps) {
  const [menu, show] = useState(false);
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
  const strip = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    show(false);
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
        show(false);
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
          show(false);
          menuButton.current?.focus();
        } else expand(false);
      }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [menu, expand]);
  return (
    <header className="tabs">
      <div
        className="tab-strip"
        ref={strip}
        role="group"
        aria-label="Open workspace tabs"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('button[aria-pressed]:enabled'),
          );
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          event.preventDefault();
          const distance = event.key === 'ArrowRight' ? 1 : -1;
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : (index + distance + buttons.length) % buttons.length;
          buttons[next].focus();
          buttons[next].click();
        }}
      >
        {active.map((p) => {
          const Icon = icons[p];
          const selected = p === pane && !file;
          return (
            <div key={p} ref={selected ? current : undefined} className={selected ? 'current' : ''}>
              <button aria-pressed={selected} onClick={() => showPane(p)}>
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
            const Icon = kind === 'markdown' ? FiBookOpen : kind === 'html' ? FiCode : FiFileText;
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
                  onClick={() => {
                    files.select(path);
                    inspect('Files');
                  }}
                >
                  <Icon />
                  <span>{label(path)}</span>
                  {modified(item) && <i className="unsaved" />}
                </button>
                <button disabled={busy} title={'Close ' + path} onClick={() => files.close(item)}>
                  <FiX />
                </button>
              </div>
            );
          })}
      </div>
      <button
        ref={menuButton}
        title="New tab"
        aria-description="Open a tool or switch files"
        aria-expanded={menu}
        onClick={() => show(!menu)}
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
        <div className="new-tab" ref={popup} role="group" aria-label="Open tab">
          {allowed.map((p) => {
            const Icon = icons[p];
            return (
              <button
                key={p}
                aria-pressed={p === pane && !file}
                onClick={() => {
                  show(false);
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
                show(false);
                menuButton.current?.focus();
                files.select(path);
                inspect('Files');
              }}
            />
          )}
        </div>
      )}
    </header>
  );
}

const reportIcons = { passed: FiCheckCircle, failed: FiXCircle, unknown: FiAlertCircle };

export function CheckReports({ review, dismiss }: { review: CodeSession['review']; dismiss: () => void }) {
  if (!review?.checks.length) {
    return (
      <div className="report">
        <strong>No results for this revision</strong>
        <small>Run checks from the task when it’s ready for review.</small>
        <button onClick={dismiss}>Back to task</button>
      </div>
    );
  }
  return failuresFirst(review.checks).map((check, index) => {
    const Icon = reportIcons[check.status];
    return (
      <section className="report" key={index}>
        <div className="report-heading">
          <strong data-result={check.status}>
            <Icon /> {check.status}
          </strong>
          <small>Revision {review.revision.slice(0, 9)}</small>
        </div>
        <code>{check.name}</code>
        <pre ref={scrollRegion} role="region" aria-label={'Check output for ' + check.name}>
          {check.output || 'No output recorded.'}
        </pre>
      </section>
    );
  });
}

export function SideChat({ api, id, visible }: { api: CodeClient; id: string; visible: boolean }) {
  const [data, read] = useState<Discussion>(),
    [error, warn] = useState(''),
    [text, type] = useState(''),
    [pending, set] = useState('');
  const last = useRef<{ question: string; requestId: string }>(undefined),
    bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible || data) return;
    let alive = true;
    api
      .discussion(id)
      .then((d) => {
        if (alive) read(d);
      })
      .catch(() => {
        if (alive) warn('Could not load side chat.');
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
    warn('');
    set(question);
    type('');
    try {
      read(await api.discussion(id, last.current));
      last.current = undefined;
    } catch (error) {
      type(question);
      warn(
        (error as { status?: number }).status === 422
          ? 'This tool needs approval. Ask in the main task to review the request.'
          : 'No answer received. Check this discussion before asking again.',
      );
    } finally {
      set('');
    }
  }
  if (!visible) return null;
  return (
    <div className="side-chat">
      <div className="replies">
        <h3>
          <FiMessageCircle /> Side chat
        </h3>
        <small>Ask about this checkout. Side chat can read files but cannot edit them or run commands.</small>
        {data?.messages.map((m, i) => (
          <div key={i}>
            <div className="ask">{m.question}</div>
            <div className="reply">{m.answer}</div>
          </div>
        ))}
        {pending && (
          <>
            <div className="ask">{pending}</div>
            <small role="status">Inspecting the checkout…</small>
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
          onChange={(e) => type(e.target.value)}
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
