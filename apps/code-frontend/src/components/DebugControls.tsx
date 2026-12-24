import { useEffect, useRef, useState } from 'react';
import type { DebugAdapter, DebugState } from '@gaia-framework/code-preview-client';

import { position, scriptAllowed } from '../debugger';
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
      return { runtime: String(saved.runtime), mode: String(saved.mode), path: String(saved.path) };
  } catch {
    /* Browser storage can be disabled. */
  }
  return { runtime: adapters[0]?.id ?? '', mode: 'run', path: '' };
}

export function DebugControls({
  task,
  projectFiles,
  adapters = fallback,
  debug,
  busy,
  send,
  read,
}: {
  task: string;
  projectFiles: (query: string) => Promise<string[]>;
  adapters?: DebugAdapter[];
  debug?: DebugState;
  busy: boolean;
  send: (command: DebugRequest) => void;
  read?: (path: string) => Promise<string>;
}) {
  const [initial] = useState(() => preset(task, adapters));
  const [projects, setProjects] = useState<string[]>();
  const [path, type] = useState(debug?.path ?? initial.path);
  const [runtime, language] = useState(debug?.runtime ?? initial.runtime);
  const [mode, setMode] = useState(initial.mode);
  const [stopLine, setStopLine] = useState('');
  const [firstSource, setFirstSource] = useState('');
  const projectLaunch = runtime.startsWith('dotnet') && /\.(csproj|dll)$/.test(path);
  const firstFile = projectLaunch && stopLine ? firstSource.trim() : '';
  const [condition, setCondition] = useState('');
  const [file, setFile] = useState('');
  const spec = adapters.find(
    (a) => a.id === (debug && !['ended', 'error'].includes(debug.state) ? debug.runtime : runtime),
  );
  const valid =
    (!firstFile || scriptAllowed(['.cs'], firstFile)) &&
    (!stopLine || /^[1-9]\d{0,5}$/.test(stopLine)) &&
    scriptAllowed(spec?.extensions, path);
  const [source, show] = useState<{ path: string; text: string }>();
  const [error, warn] = useState('');
  const [loading, load] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const paused = debug?.state === 'paused';
  const active = debug && !['ended', 'error'].includes(debug.state);
  const shown = source?.path ?? debug?.path;
  const at = position(debug, shown);
  const lines = debug?.points?.filter((p) => p.path === shown).map((p) => p.line) ?? debug?.breakpoints ?? [];
  const feature = (name: string) => spec?.features.includes(name);
  async function openSource(name: string) {
    if (!read || !name) return;
    try {
      show({ path: name, text: await read(name) });
      warn('');
    } catch {
      warn('Choose a source file in this revision.');
    }
  }

  const missingSource = active && !source && !debug.path.endsWith('.dll') ? debug.path : undefined;

  useEffect(() => {
    if (!missingSource || !read) return;

    let current = true;
    void read(missingSource).then(
      (text) => {
        if (current) {
          show({ path: missingSource, text });
          warn('');
        }
      },
      () => {
        if (current) warn('Could not reload this script. Debugger controls are still available.');
      },
    );

    return () => {
      current = false;
    };
  }, [missingSource, read]);

  useEffect(() => {
    const box = view.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (box && row) box.scrollTop = row.offsetTop - box.clientHeight / 2;
  }, [at, source]);

  async function discoverProjects() {
    load(true);
    warn('');
    try {
      const [solutions, entries] = await Promise.all([projectFiles('.sln'), projectFiles('.csproj')]);
      const projects = entries.filter((file) => file.endsWith('.csproj'));
      setProjects([...solutions.filter((file) => /\.slnx?$/.test(file)), ...projects]);
      if (!projects.length) warn('No C# project was found. Enter a source file instead.');
    } catch {
      warn('Could not list projects. Enter a relative path or try again.');
    } finally {
      load(false);
    }
  }

  async function start() {
    if (!read || busy || !valid) return;
    load(true);
    warn('');
    try {
      if (firstFile) show({ path: firstFile, text: await read(firstFile) });
      else if (path.endsWith('.dll')) show(undefined);
      else show({ path, text: await read(path) });
      try {
        localStorage.setItem('gaia.launch.' + task, JSON.stringify({ runtime, path, mode }));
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
      warn('Cannot open this script. Check the path and refresh the snapshot.');
    } finally {
      load(false);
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

  return (
    <details className="debug-controls">
      <summary>Debugger</summary>
      {!active && (
        <>
          <p>
            Run in a fresh isolated snapshot. Choose an entry file. Launch settings are saved on this device.
          </p>
          {runtime.startsWith('dotnet') && (
            <div className="ops">
              <button type="button" disabled={loading || busy} onClick={() => void discoverProjects()}>
                Find projects
              </button>
              {projects?.length ? (
                <select
                  aria-label="Solution and project files"
                  value={projects.includes(path) ? path : ''}
                  onChange={(e) => type(e.target.value)}
                >
                  <option value="">Choose an executable project</option>
                  {projects.map((file) => (
                    <option key={file} value={file} disabled={!file.endsWith('.csproj')}>
                      {file}
                    </option>
                  ))}
                </select>
              ) : null}
              {projectLaunch && (
                <input
                  aria-label="Initial breakpoint file"
                  placeholder="Breakpoint file · src/Program.cs"
                  value={firstSource}
                  onChange={(event) => setFirstSource(event.target.value)}
                  maxLength={511}
                />
              )}
              {mode === 'test' && (
                <small>
                  Choose a standalone MSTest file or an executable Microsoft.Testing.Platform project.
                </small>
              )}
            </div>
          )}
          <div className="ops">
            <select
              aria-label="Runtime"
              value={runtime}
              onChange={(e) => {
                language(e.target.value);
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
            <input
              aria-label="Script path"
              value={path}
              placeholder={'Entry file · ' + spec?.extensions.join(', ')}
              onChange={(e) => type(e.target.value)}
              maxLength={511}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void start();
                }
              }}
            />
            <input
              aria-label="Break at line"
              inputMode="numeric"
              placeholder="Break at line (optional)"
              value={stopLine}
              maxLength={6}
              onChange={(e) => setStopLine(e.target.value)}
            />
            <button type="button" disabled={busy || loading || !read || !valid} onClick={start}>
              Start debugger
            </button>
          </div>
        </>
      )}
      {!read && <small>Reopen the shell to load the latest revision.</small>}
      {error && <small role="alert">{error}</small>}
      {debug && (
        <>
          <div className="debug-heading">
            <strong>{debug.path}</strong>
            <small role="status">{paused && at ? 'Paused at line ' + at : debug.state}</small>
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
                  <small>{source.path} · Select a line number to toggle a breakpoint.</small>
                  <div className="debug-code" ref={view}>
                    {source.text.split('\n').map((row, i) => (
                      <div key={i} aria-current={at === i + 1 ? 'step' : undefined}>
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
          {debug.output && <pre aria-label="Debug output">{debug.output}</pre>}
        </>
      )}
    </details>
  );
}
