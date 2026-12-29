import { occurrenceKeys, scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { DebugAdapter, DebugState } from '@gaia-framework/code-preview-client';

import { pausedSource, position, scriptAllowed } from './debugger';
import { DebugFilePicker, type FindFiles } from './DebugFilePicker';
import { DebugInspector } from './DebugInspector';
import { DebugToolbar } from './DebugToolbar';
import './debug.css';

export interface DebugRequest {
  action: string;
  runtime?: string;
  path?: string;
  lines?: number[];
  mode?: string;
  breakpointPath?: string;
  conditions?: string[];
  frameId?: number;
  threadId?: number;
  reference?: number;
  expression?: string;
  enabled?: boolean;
  x?: number;
  y?: number;
}

const fallback = [
  { id: 'node', label: 'Node.js', extensions: ['.js', '.mjs', '.cjs'], features: [], modes: ['run'] },
  { id: 'python', label: 'Python', extensions: ['.py'], features: [], modes: ['run'] },
] as DebugAdapter[];

function preset(task: string, adapters: DebugAdapter[]) {
  try {
    const saved = JSON.parse(localStorage.getItem('gaia.launch.' + task) ?? 'null');
    if (
      adapters.some((a) => a.id === saved?.runtime && a.modes.includes(saved.mode)) &&
      typeof saved.path === 'string'
    )
      return {
        runtime: String(saved.runtime),
        mode: String(saved.mode),
        path: String(saved.path),
        source: typeof saved.source === 'string' ? saved.source : '',
        line: typeof saved.line === 'string' ? saved.line : '',
      };
  } catch {
    /* Browser storage can be disabled. */
  }
  return { runtime: adapters[0]?.id ?? '', mode: 'run', path: '', source: '', line: '' };
}

export function DebugControls({
  task,
  launchPage,
  projectFiles,
  adapters = fallback,
  debug,
  interrupted,
  busy,
  send,
  read,
}: Readonly<{
  task: string;
  launchPage?: string;
  projectFiles: FindFiles;
  adapters?: DebugAdapter[];
  debug?: DebugState;
  interrupted?: boolean;
  busy: boolean;
  send: (command: DebugRequest) => void;
  read?: (path: string, signal?: AbortSignal) => Promise<string>;
}>) {
  const [initial] = useState(() =>
    launchPage && adapters.some((a) => a.id === 'browser')
      ? { runtime: 'browser', mode: 'run', path: launchPage, source: '', line: '' }
      : preset(task, adapters),
  );
  const [projects, setProjects] = useState<string[]>();
  const preferPage = launchPage && initial.runtime === 'browser';
  const [path, setPath] = useState(preferPage ? initial.path : (debug?.path ?? initial.path));
  const [runtime, setRuntime] = useState(preferPage ? initial.runtime : (debug?.runtime ?? initial.runtime));
  const [mode, setMode] = useState(initial.mode);
  const [stopLine, setStopLine] = useState(initial.line);
  const [firstSource, setFirstSource] = useState(initial.source);
  const browser = runtime === 'browser';
  const webProject = browser && path.endsWith('.html');
  const projectLaunch = runtime.startsWith('dotnet') && /\.(csproj|dll)$/.test(path);
  const sourceExtensions = browser ? ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts'] : ['.cs'];
  const firstFile = (webProject || projectLaunch) && stopLine ? firstSource.trim() : '';
  const [condition, setCondition] = useState('');
  const [file, setFile] = useState('');
  const spec = adapters.find(
    (a) => a.id === (debug && !['ended', 'error'].includes(debug.state) ? debug.runtime : runtime),
  );
  const valid =
    (!firstFile || scriptAllowed(sourceExtensions, firstFile)) &&
    (!stopLine || /^[1-9]\d{0,5}$/.test(stopLine)) &&
    scriptAllowed(spec?.extensions, path);
  const [source, setSource] = useState<{ path: string; text: string }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const paused = debug?.state === 'paused';
  const active = debug && !['ended', 'error'].includes(debug.state);
  const shown = source?.path ?? debug?.path;
  const at = position(debug, shown);
  const lines = debug?.points?.filter((p) => p.path === shown).map((p) => p.line) ?? debug?.breakpoints ?? [];
  const feature = (name: string) => spec?.features.includes(name);
  const sourceRequest = useRef<AbortController | undefined>(undefined);
  const preparation = useRef<AbortController | undefined>(undefined);

  useEffect(
    () => () => {
      sourceRequest.current?.abort();
      preparation.current?.abort();
    },
    [read, projectFiles],
  );

  function prepare() {
    preparation.current?.abort();
    preparation.current = new AbortController();
    return preparation.current.signal;
  }

  async function openSource(name: string) {
    if (!read || !name) return;
    sourceRequest.current?.abort();
    const request = new AbortController();
    sourceRequest.current = request;
    try {
      const text = await read(name, request.signal);
      if (request.signal.aborted) return;
      setSource({ path: name, text });
      setError('');
    } catch {
      if (!request.signal.aborted) setError('Choose a source file in this revision.');
    }
  }

  // Follow stops across modules and reconnects. Browsing another file while
  // paused must not cause the next status poll to switch the editor back.
  const framePath = pausedSource(debug);
  const restoreSource = useEffectEvent(() => {
    const entry = debug?.path;
    const target = framePath || (!source && !entry?.endsWith('.dll') ? entry : undefined);
    if (target && target !== source?.path) void openSource(target);
    return () => {
      sourceRequest.current?.abort();
    };
  });

  useEffect(() => {
    if (!active || !read) return;
    return restoreSource();
  }, [active, framePath, read]);

  useEffect(() => {
    const box = view.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (box && row) box.scrollTop = row.offsetTop - box.clientHeight / 2;
  }, [at, source]);

  async function discoverProjects() {
    const signal = prepare();
    setLoading(true);
    setError('');
    try {
      if (browser) {
        const entries = (await projectFiles('.html', undefined, signal)).files.filter((file) =>
          file.endsWith('.html'),
        );
        if (signal.aborted) return;
        setProjects(entries);
        if (!entries.length) setError('No HTML entry found. Choose a script or React component instead.');
        return;
      }
      const [{ files: solutions }, { files: entries }] = await Promise.all([
        projectFiles('.sln', undefined, signal),
        projectFiles('.csproj', undefined, signal),
      ]);
      if (signal.aborted) return;
      const projects = entries.filter((file) => file.endsWith('.csproj'));
      setProjects([...solutions.filter((file) => /\.slnx?$/.test(file)), ...projects]);
      if (!projects.length) setError('No C# project was found. Enter a source file instead.');
    } catch {
      if (!signal.aborted) setError('Could not list projects. Enter a relative path or try again.');
    } finally {
      setLoading(false);
    }
  }

  async function start() {
    if (!read || busy || loading || !valid) return;
    const signal = prepare();
    setLoading(true);
    setError('');
    try {
      const entry = firstFile || (!path.endsWith('.dll') && path);
      const text = entry ? await read(entry, signal) : '';
      if (signal.aborted) return;
      setSource(entry ? { path: entry, text } : undefined);
      try {
        localStorage.setItem(
          'gaia.launch.' + task,
          JSON.stringify({ runtime, path, mode, source: firstFile, line: stopLine }),
        );
      } catch {
        /* optional */
      }
      setCondition('');
      setFile('');

      send({
        action: 'start',
        runtime,
        path,
        mode,
        breakpointPath: firstFile || undefined,
        lines: stopLine ? [Number(stopLine)] : [],
      });
    } catch {
      if (!signal.aborted) setError('Cannot open this script. Check the path and refresh the snapshot.');
    } finally {
      setLoading(false);
    }
  }

  function toggle(line: number) {
    const next = lines.includes(line) ? lines.filter((n) => n !== line) : [...lines, line];
    send({
      action: 'breakpoints',
      path: shown,
      lines: next,
      conditions: next.map((n) =>
        n === line
          ? condition
          : (debug?.points?.find((p) => p.path === shown && p.line === n)?.condition ?? ''),
      ),
    });
  }

  // Keep the user's launch settings while preventing interactions with a
  // stale frame or stopped thread until the shell state is known.
  if (interrupted) return null;
  const debugStatus = () => {
    if (paused) {
      if (at) return 'Paused at line ' + at;
      return 'Paused · see stack';
    }
    return debug?.state;
  };

  const setup = () => {
    if (active) return null;
    return (
      <>
        <p>
          Run in a fresh isolated snapshot. Choose an entry file. Launch settings are saved on this device.
        </p>
        <div className="ops">
          <select
            aria-label="Runtime"
            disabled={loading}
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value);
              setProjects(undefined);
              setFirstSource('');
              setStopLine('');
              setPath('');
              setError('');
              setMode('run');
            }}
          >
            {adapters.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
          {spec && spec.modes.length > 1 && (
            <select aria-label="Launch mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              {spec.modes.map((m) => (
                <option key={m} value={m}>
                  {m === 'run' ? 'Run' : 'Test'}
                </option>
              ))}
            </select>
          )}
        </div>
        {(runtime.startsWith('dotnet') || browser) && (
          <div className="ops">
            <button type="button" disabled={loading || busy} onClick={() => void discoverProjects()}>
              {browser ? 'Find web apps' : 'Find projects'}
            </button>
            {projects?.length ? (
              <select
                aria-label={browser ? 'HTML entry files' : 'Solution and project files'}
                value={projects.includes(path) ? path : ''}
                onChange={(e) => {
                  setPath(e.target.value);
                  setFirstSource('');
                  setStopLine('');
                }}
              >
                <option value="">
                  {browser ? 'Choose an HTML entry' : 'Choose an executable project'}
                </option>
                {projects.map((file) => (
                  <option key={file} value={file} disabled={!browser && !file.endsWith('.csproj')}>
                    {file}
                  </option>
                ))}
              </select>
            ) : null}
            {browser && (
              <small>
                Open an HTML entry with Vite or run a React component directly. Only configured API routes
                are available.
              </small>
            )}
            {mode === 'test' && (
              <small>
                Choose a standalone MSTest file or an executable Microsoft.Testing.Platform project.
              </small>
            )}
          </div>
        )}

        <div className="debug-launch">
          <div className="debug-path">
            <label>
              Entry file{' '}
              <input
                aria-label="Script path"
                title={path}
                value={path}
                placeholder={'Entry file · ' + spec?.extensions.join(', ')}
                onChange={(e) => setPath(e.target.value)}
                maxLength={511}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void start();
                  }
                }}
              />
            </label>
            <DebugFilePicker
              key={runtime}
              label="Choose entry file"
              find={projectFiles}
              disabled={!read || loading || busy}
              extensions={spec?.extensions ?? []}
              choose={(value) => {
                setPath(value);
                setFirstSource('');
                setStopLine('');
                setError('');
              }}
            />
          </div>
          <div className="debug-launch-row">
            {(projectLaunch || webProject) && (
              <div className="debug-path">
                <label>
                  Breakpoint file{' '}
                  <input
                    aria-label="Initial breakpoint file"
                    placeholder={
                      browser ? 'Breakpoint file · src/App.tsx' : 'Breakpoint file · src/Program.cs'
                    }
                    value={firstSource}
                    title={firstSource}
                    onChange={(event) => setFirstSource(event.target.value)}
                    maxLength={511}
                  />
                </label>
                <DebugFilePicker
                  label="Choose breakpoint file"
                  find={projectFiles}
                  disabled={!read || loading || busy}
                  extensions={sourceExtensions}
                  choose={(value) => {
                    setFirstSource(value);
                    setStopLine('');
                  }}
                />
              </div>
            )}

            <label>
              Breakpoint line{' '}
              <input
                aria-label="Break at line"
                inputMode="numeric"
                placeholder="Optional"
                value={stopLine}
                maxLength={6}
                onChange={(e) => setStopLine(e.target.value)}
              />
            </label>
          </div>
        </div>
        <div className="ops">
          <button type="button" disabled={busy || loading || !read || !valid} onClick={start}>
            Start debugger
          </button>
        </div>
      </>
    );
  };

  function currentSource() {
    return paused && at ? shown : debug?.path;
  }

  const debugTitle = currentSource();
  const lineKey = occurrenceKeys();
  return (
    <details className="debug-controls" open={!!launchPage || undefined}>
      <summary>Debugger</summary>
      {active && preferPage && (debug.runtime !== 'browser' || debug.path !== launchPage) && (
        <small><output>A debugger is already running. Stop it before starting {launchPage}.</output></small>
      )}
      {setup()}
      {!read && <small>Reopen the shell to load the latest revision.</small>}
      {error && <small role="alert">{error}</small>}
      {debug && (
        <>
          <div className="debug-heading">
            <strong title={debugTitle}>{debugTitle}</strong>
            <small><output>{debugStatus()}</output></small>
          </div>
          {debug.state === 'error' && <small role="alert">{debug.reason}</small>}
          {active && (
            <>
              <DebugToolbar
                debug={debug}
                busy={busy}
                send={send}
                feature={feature}
                advanced={adapters !== fallback}
              />
              {adapters !== fallback && read && (
                <details className="debug-options">
                  <summary>Source and breakpoints</summary>
                  <div className="ops">
                    <input
                      aria-label="Source path"
                      placeholder={debug.path}
                      value={file}
                      onChange={(e) => setFile(e.target.value)}
                    />
                    <button type="button" onClick={() => void openSource(file || debug.path)}>
                      Open file
                    </button>
                    {feature('conditional') && (
                      <input
                        value={condition}
                        placeholder="Condition · count == 3"
                        aria-label="Breakpoint condition"
                        onChange={(e) => setCondition(e.target.value)}
                      />
                    )}
                    {debug.points?.map((p) => (
                      <button
                        type="button"
                        key={p.path + ':' + p.line}
                        onClick={() => void openSource(p.path)}
                      >
                        {p.path}:{p.line} {p.condition}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              {source && read && (
                <>
                  <small className="debug-file">{source.path}</small>
                  <small>Select a line number to toggle a breakpoint.</small>
                  <div className="debug-code" ref={view}>
                    {source.text.split('\n').map((row, i) => (
                      <div key={lineKey(source.path + ':' + row)} aria-current={at === i + 1 ? 'step' : undefined}>
                        <button
                          type="button"
                          aria-label={'Breakpoint line ' + (i + 1)}
                          aria-pressed={lines.includes(i + 1)}
                          disabled={
                            busy ||
                            (!paused && debug.state !== 'running') ||
                            (!lines.includes(i + 1) && lines.length >= 64)
                          }
                          onClick={() => toggle(i + 1)}
                        >
                          {lines.includes(i + 1) ? '● ' : ''}
                          {i + 1}
                        </button>
                        <code>{row}</code>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {paused && (
                <DebugInspector
                  debug={debug}
                  busy={busy}
                  send={send}
                  feature={feature}
                  openSource={openSource}
                />
              )}
            </>
          )}
          {debug.output && (
            <section aria-label="Debug output">
              <pre ref={scrollRegion}>
                {debug.output}
              </pre>
            </section>
          )}
        </>
      )}
    </details>
  );
}
