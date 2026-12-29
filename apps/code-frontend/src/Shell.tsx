import { useScrollRegion } from '@gaia-framework/code-preview-client/react';
import { DebugControls, type DebugRequest } from './components/debugger/DebugControls';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSession, ShellOutput } from '@gaia-framework/code-preview-client';
import { FiGlobe, FiRefreshCw, FiTerminal } from 'react-icons/fi';
import { expired, idleHint, withoutFrame } from './browser/session';

const Console = lazy(() => import('./components/tools/Console'));

export function Shell({
  api,
  session,
  vt,
  local,
  launchPage,
  browse,
}: Readonly<{
  launchPage?: string;
  browse?: (lease: ShellOutput) => void;
  local?: boolean;
  api: CodeClient;
  session: CodeSession;
  vt?: boolean;
}>) {
  const [interactive, setInteractive] = useState(false);
  const [terminal, setTerminal] = useState<ShellOutput>(),
    [line, setLine] = useState(''),
    [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const sending = useRef(false);
  const recovery = useRef<AbortController | undefined>(undefined);
  const output = useRef<HTMLPreElement>(null);
  const attachOutput = useScrollRegion(output);
  const id = terminal?.id;
  const uncertain = !!id && !!actionError;
  const blocked = busy || uncertain || !!problem;
  const sessionId = session.id;
  useEffect(() => () => recovery.current?.abort(), [sessionId]);
  const interrupted = useCallback(() => {
    setInteractive(false);
    setTerminal((current) => current && withoutFrame(current));
    setActionError(
      'Terminal connection interrupted. Input may have reached the shell. Check its status before continuing.',
    );
  }, []);
  const projectFiles = useCallback(
    (query: string, cursor?: string, signal?: AbortSignal) => api.filePage(sessionId, query, cursor, signal),
    [api, sessionId],
  );
  const readSource = useCallback(
    async (path: string, signal?: AbortSignal) => (await api.file(sessionId, path, signal)).content,
    [api, sessionId],
  );

  useEffect(() => {
    if (!id || busy || interactive || uncertain) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let reading = false;
    const visibility = () => {
      clearTimeout(timer);
      if (!document.hidden && !reading) void read();
    };
    async function read() {
      if (!document.hidden) {
        reading = true;
        try {
          const result = await api.shell(sessionId, { op: 'read', id }, signal);
          if (!signal.aborted) {
            setTerminal(result);
            setProblem('');
          }
        } catch (e) {
          if (!signal.aborted) {
            if (expired(e)) {
              setTerminal(undefined);
              setProblem('Shell ended. Open a new session to continue.');
              return;
            }
            setProblem('Connection interrupted. Retrying without sending commands.');
          }
        } finally {
          reading = false;
        }
      }
      if (!signal.aborted && !document.hidden) timer = window.setTimeout(read, 900);
    }
    document.addEventListener('visibilitychange', visibility);
    if (!document.hidden) timer = window.setTimeout(read, 650);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', visibility);
      clearTimeout(timer);
    };
  }, [api, id, sessionId, busy, interactive, uncertain]);

  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [terminal?.output]);

  async function refreshStatus() {
    if (sending.current || !id || !uncertain) return;
    sending.current = true;
    setBusy(true);
    const request = new AbortController();
    recovery.current = request;
    const { signal } = request;
    let capturing = false;
    try {
      const state = await api.shell(sessionId, { op: 'read', id }, signal);
      if (signal.aborted) return;
      capturing = state.debug?.runtime === 'browser' && state.debug.state === 'running';
      const current = capturing
        ? await api.shell(sessionId, { op: 'debug', id, sequence: state.sequence, action: 'capture' }, signal)
        : state;
      if (signal.aborted) return;
      setTerminal(current);
      setActionError('');
    } catch (error) {
      if (signal.aborted) return;
      if (!capturing && expired(error)) {
        setTerminal(undefined);
        setActionError('This session ended. Open a new one to continue.');
      } else setActionError('Could not confirm the latest status. No command was repeated.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function send(op: 'open' | 'close' | 'line' | 'interrupt' | 'debug', command?: DebugRequest) {
    if (sending.current || busy || (op !== 'open' && blocked)) return;
    sending.current = true;
    setBusy(true);
    setActionError('');
    setProblem('');
    try {
      const response = await api.shell(sessionId, {
        ...command,
        op,
        id,
        sequence: terminal?.sequence,
        line: op === 'line' ? line : undefined,
        version: session.version,
      });
      setTerminal(op === 'close' ? undefined : response);
      if (!command) setLine('');
    } catch {
      if (op === 'line') setLine('');
      setTerminal((current) => current && withoutFrame(current));
      setActionError(
        op === 'open'
          ? 'Could not confirm the connection. Open or resume to check this session.'
          : 'This action may have taken effect. Refresh the status and check the output before continuing.',
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const shellTitle = () => {
    if (local) return 'Local Agent debugger';
    if (terminal?.debugOnly) return 'Preview session';
    return 'Interactive shell';
  };

  const shellHint = () => {
    if (local) return 'This grant allows debugging only. No network access.';
    if (terminal?.debugOnly) return 'Only configured services are reachable. End this preview to open a shell.';
    return 'Shell edits disappear when it closes. No shell network access.';
  };

  const closeTitle = () => {
    if (local) return 'Close debugger';
    if (terminal?.debugOnly) return 'End preview session';
    return 'End shell';
  };

  const connectTitle = () => {
    if (busy) return 'Connecting…';
    if (local) return 'Open or resume debugger';
    return 'Open or resume shell';
  };

  return (
    <form
      className="terminal"
      onSubmit={(e) => {
        e.preventDefault();
        if (terminal && line.trim()) void send('line');
      }}
    >
      <strong>
        <FiTerminal />{' '}
        {shellTitle()}
      </strong>
      <small>
        Isolated copy. {terminal && idleHint(terminal.idleTimeoutSeconds)}{' '}
        {shellHint()}
      </small>
      {(problem || actionError) && (
        <div className="terminal-recovery">
          <p role="alert">{problem || actionError}</p>
          {uncertain && (
            <button type="button" disabled={busy} className="primary" onClick={() => void refreshStatus()}>
              <FiRefreshCw /> {busy ? 'Checking status…' : 'Refresh status'}
            </button>
          )}
        </div>
      )}
      {launchPage && !terminal && (
        <small>Browser debugger · {launchPage}. Open the shell to review the launch settings.</small>
      )}
      {launchPage && terminal && !terminal.adapters?.some((a) => a.id === 'browser') && (
        <small><output>This host does not offer the Chromium debugger.</output></small>
      )}
      {terminal ? (
        <>
          <small>
            Snapshot {terminal.revision.slice(0, 10)}
            {session.review?.revision !== terminal.revision ? ' · Earlier revision' : ''}
          </small>
          {browse &&
            terminal.debug?.runtime === 'browser' &&
            ['paused', 'starting', 'running'].includes(terminal.debug.state) && (
              <button type="button" disabled={blocked} onClick={() => browse(terminal)}>
                <FiGlobe /> Open in Browser
              </button>
            )}
          {vt && !terminal.debugOnly && (
            <button type="button" disabled={blocked} onClick={() => setInteractive(!interactive)}>
              {interactive ? 'Return to line mode' : 'Interactive terminal'}
            </button>
          )}
          {interactive ? (
            <Suspense fallback={<small>Connecting…</small>}>
              <Console
                api={api}
                id={session.id}
                initial={terminal}
                report={setTerminal}
                interrupted={interrupted}
              />
            </Suspense>
          ) : (
            <>
              {terminal.dap && (
                <DebugControls
                  key={terminal.id}
                  launchPage={launchPage}
                  adapters={terminal.adapters}
                  task={sessionId}
                  projectFiles={projectFiles}
                  debug={terminal.debug}
                  interrupted={uncertain || !!problem}
                  read={
                    !uncertain && !problem && session.review?.revision === terminal.revision
                      ? readSource
                      : undefined
                  }
                  busy={blocked || !!line}
                  send={(value) => void send('debug', value)}
                />
              )}
              <section className="terminal-output" aria-label="Terminal output">
                <pre ref={attachOutput} aria-label="Terminal output">{terminal.output}</pre>
              </section>
              {!terminal.debugOnly && (
                <input
                  aria-label="Shell input"
                  disabled={blocked}
                  placeholder="Enter a command"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={2048}
                  value={line}
                  onChange={(e) => setLine(e.target.value)}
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
              )}
              <div className="ops">
                {!terminal.debugOnly && (
                  <>
                    <button type="submit" className="primary" disabled={blocked || !line.trim()}>
                      Send
                    </button>
                    <button type="button" disabled={blocked} onClick={() => send('interrupt')}>
                      Interrupt
                    </button>
                  </>
                )}
                <button type="button" disabled={blocked} onClick={() => send('close')}>
                  {closeTitle()}
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        <button type="button" onClick={() => send('open')} disabled={busy || session.state !== 'review'}>
          {connectTitle()}
        </button>
      )}
    </form>
  );
}
