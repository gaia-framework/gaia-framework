import { useEffect, useRef, useState } from 'react';
import {
  FiPlus,
  FiX,
  FiMinimize2,
  FiMaximize2,
  FiFileText,
  FiCheckCircle,
  FiFolder,
  FiTerminal,
  FiMessageCircle,
  FiArrowUp,
} from 'react-icons/fi';
import type { CodeClient, Discussion } from '@gaia-framework/code-preview-client';

const icons = {
  Changes: FiFileText,
  Files: FiFolder,
  Checks: FiCheckCircle,
  Terminal: FiTerminal,
  'Side chat': FiMessageCircle,
};

export type Pane = keyof typeof icons;

type TabsProps = {
  pane: Pane;
  focus: boolean;
  interactive: boolean;
  terminal?: boolean;
  chat: boolean;
  inspect: (p?: Pane) => void;
  expand: (v: boolean) => void;
  file?: string;
};

export function Tabs({ pane, focus, interactive, terminal = true, chat, inspect, expand, file }: TabsProps) {
  const [open, update] = useState<Pane[]>(['Changes']),
    [menu, show] = useState(false);
  const allowed = (Object.keys(icons) as Pane[]).filter((p) =>
    p === 'Terminal'
      ? interactive && terminal
      : p === 'Side chat'
        ? chat
        : interactive || !['Files', 'Terminal'].includes(p),
  );
  const active = Array.from(new Set([...open, pane])).filter((p) => allowed.includes(p));
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    update((prev) => (prev.includes(pane) ? prev : [...prev, pane]));
    show(false);
    current.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [pane]);
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        if (menu) show(false);
        else expand(false);
      }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [menu, expand]);
  return (
    <header className="tabs">
      <div className="tab-strip">
        {active.map((p) => {
          const Icon = icons[p];
          return (
            <div key={p} className={p === pane ? 'current' : ''}>
              <button
                ref={p === pane ? current : undefined}
                aria-pressed={pane === p}
                onClick={() => inspect(p)}
              >
                <Icon />
                <span>{p === 'Files' && file ? file.split('/').pop() : p}</span>
              </button>
              <button
                title={'Close ' + p}
                onClick={() => {
                  const keep = active.filter((t) => t !== p);
                  update(keep);
                  if (p === pane) inspect(keep.at(-1));
                }}
              >
                <FiX />
              </button>
            </div>
          );
        })}
      </div>
      <button title="New tab" aria-expanded={menu} onClick={() => show(!menu)}>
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
        <div className="new-tab">
          {allowed.map((p) => {
            const Icon = icons[p];
            return (
              <button
                key={p}
                onClick={() => {
                  show(false);
                  inspect(p);
                }}
              >
                <Icon />
                {p}
              </button>
            );
          })}
        </div>
      )}
    </header>
  );
}

export function SideChat({ api, id }: { api: CodeClient; id: string }) {
  const [data, read] = useState<Discussion>(),
    [error, warn] = useState(''),
    [text, type] = useState(''),
    [pending, set] = useState('');
  const last = useRef<{ question: string; requestId: string }>(undefined),
    bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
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
  }, [api, id]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [data, pending]);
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
    } catch {
      type(question);
      warn('No answer received. Check this discussion before asking again.');
    } finally {
      set('');
    }
  }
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
        <button title="Send question" className="primary" disabled={!data || !text.trim() || !!pending}>
          <FiArrowUp />
        </button>
      </form>
    </div>
  );
}
