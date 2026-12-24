import { DebugControls } from './components/DebugControls';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSession, ShellOutput } from '@gaia-framework/code-preview-client';
import { FiTerminal } from 'react-icons/fi';

const Console = lazy(() => import('./components/Console'));
export function Shell({ api, session, vt }: { api: CodeClient; session: CodeSession; vt?: boolean }) {
  const [interactive, connect] = useState(false);
  const [terminal, update] = useState<ShellOutput>(),
    [line, type] = useState(''),
    [problem, warn] = useState('');
  const [busy, setBusy] = useState(false);
  const output = useRef<HTMLPreElement>(null);
  const id = terminal?.id;
  const sessionId = session.id;
  useEffect(() => {
    if (!id || busy || interactive) return;
    let timer: number,
      live = true;
    async function read() {
      if (!document.hidden) {
        try {
          const result = await api.shell(sessionId, { op: 'read', id });
          if (live) {
            update(result);
            warn('');
          }
        } catch (e) {
          if (live) {
            if ((e as { status?: number }).status === 409) {
              update(undefined);
              warn('Shell ended. Open a new session to continue.');
              return;
            }
            warn('Connection interrupted. Retrying without sending commands.');
          }
        }
      }
      if (live) timer = window.setTimeout(read, 900);
    }
    timer = window.setTimeout(read, 650);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, id, sessionId, busy, interactive]);
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [terminal?.output]);
  async function send(op: 'open' | 'close' | 'line' | 'interrupt', command?: string) {
    if (busy) return;
    setBusy(true);
    warn('');
    try {
      const response = await api.shell(sessionId, {
        op,
        id,
        sequence: terminal?.sequence,
        line: op === 'line' ? (command ?? line) : undefined,
        version: session.version,
      });
      update(op === 'close' ? undefined : response);
      if (!command) type('');
    } catch {
      warn('Could not confirm this operation. Check the output before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="terminal"
      onSubmit={(e) => {
        e.preventDefault();
        if (terminal && line.trim()) void send('line');
      }}
    >
      <strong>
        <FiTerminal /> Interactive shell
      </strong>
      <small>Five-minute isolated copy. No network. Shell edits disappear when it closes.</small>
      {problem && <p role="alert">{problem}</p>}
      {terminal ? (
        <>
          <small>
            Snapshot {terminal.revision.slice(0, 10)}
            {session.review?.revision !== terminal.revision ? ' · Earlier revision' : ''}
          </small>
          {vt && (
            <button type="button" disabled={busy} onClick={() => connect(!interactive)}>
              {interactive ? 'Return to line mode' : 'Interactive terminal'}
            </button>
          )}
          {interactive ? (
            <Suspense fallback={<small>Connecting…</small>}>
              <Console api={api} id={session.id} initial={terminal} report={update} />
            </Suspense>
          ) : (
            <>
              <DebugControls busy={busy || !!line} send={(value) => void send('line', value)} />
              <pre ref={output} tabIndex={0} aria-label="Terminal output">
                {terminal.output}
              </pre>
              <input
                aria-label="Shell input"
                placeholder="Enter a command"
                autoComplete="off"
                spellCheck={false}
                maxLength={2048}
                value={line}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.ctrlKey &&
                    e.key === 'c' &&
                    e.currentTarget.selectionStart === e.currentTarget.selectionEnd
                  ) {
                    e.preventDefault();
                    void send('interrupt');
                  }
                }}
              />
              <div className="ops">
                <button className="primary" disabled={busy || !line.trim()}>
                  Send
                </button>
                <button type="button" disabled={busy} onClick={() => send('interrupt')}>
                  Interrupt
                </button>
                <button type="button" disabled={busy} onClick={() => send('close')}>
                  End shell
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        <button type="button" onClick={() => send('open')} disabled={busy || session.state !== 'review'}>
          {busy ? 'Connecting…' : 'Open or resume shell'}
        </button>
      )}
    </form>
  );
}
