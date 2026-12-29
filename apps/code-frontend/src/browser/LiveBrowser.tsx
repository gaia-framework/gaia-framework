import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import {
  FiArrowLeft,
  FiArrowRight,
  FiCamera,
  FiChevronLeft,
  FiChevronRight,
  FiGlobe,
  FiPlay,
  FiRotateCw,
  FiSquare,
  FiTerminal,
} from 'react-icons/fi';
import { useFilePage } from '../components/files/useFilePage';
import { scriptAllowed } from '../components/debugger/debugger';
import { BrowserViewport } from './BrowserViewport';
import {
  active,
  BrowserSession,
  desktop,
  dimensionsMatch,
  idleHint,
  renewalDelay,
  resizable,
  supportsInput,
  viewportOf,
  type BrowserInput,
  type BrowserView,
  type Viewport,
} from './session';
import './browser.css';

type Props = {
  api: CodeClient;
  session: CodeSession;
  initialLease?: string;
  launchPage?: string;
  remember: (id?: string) => void;
  ready: boolean;
  dirty: boolean;
  terminal: (path?: string) => void;
};

const extensions = ['.html', '.js', '.jsx', '.ts', '.tsx'];

function EntryPicker({
  api,
  session,
  path,
  select,
}: Readonly<
  Pick<Props, 'api' | 'session'> & {
    path: string;
    select: (path: string) => void;
  }
>) {
  const [manual, setManual] = useState(false);
  const page = useFilePage(
    api,
    session.id,
    session.review?.revision,
    !manual,
    extensions.find((ext) => path.endsWith(ext)) ?? '.html',
  );
  const entries = page.files.filter((name) => name.endsWith(page.find) && scriptAllowed(extensions, name));
  const selected = path && !entries.includes(path) ? [path, ...entries] : entries;
  const fileStatus = () => {
    if (page.loading) return 'Finding files…';
    if (entries.length) return 'Choose a file';
    return 'No matching files';
  };

  return (
    <div className="browser-picker">
      {manual ? (
        <input
          aria-label="Relative entry path"
          placeholder="Enter a path, e.g. src/App.tsx"
          value={path}
          onChange={(e) => select(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      ) : (
        <div>
          <select
            aria-label="Web entry type"
            value={page.find}
            onChange={(e) => {
              select('');
              page.query(e.target.value);
            }}
          >
            {extensions.map((ext) => (
              <option key={ext} value={ext}>
                {ext.slice(1).toUpperCase()}
              </option>
            ))}
          </select>
          <select
            aria-label="Web entry files"
            disabled={page.loading || !entries.length}
            value={path}
            onChange={(e) => select(e.target.value)}
          >
            <option value="" disabled>
              {fileStatus()}
            </option>
            {selected.map((file) => (
              <option key={file} value={file}>
                {file}
              </option>
            ))}
          </select>
          {(page.back || page.next) && (
            <>
              <button
                type="button"
                aria-label="Previous files"
                onClick={page.back}
                disabled={!page.back || page.loading}
              >
                <FiChevronLeft />
              </button>
              <button
                type="button"
                aria-label="Next files"
                onClick={page.next}
                disabled={!page.next || page.loading}
              >
                <FiChevronRight />
              </button>
            </>
          )}
        </div>
      )}
      <button className="browser-path" type="button" onClick={() => setManual(!manual)}>
        {manual ? 'Choose from files' : 'Enter a path instead'}
      </button>
      {!manual && page.error && (
        <small>
          {page.error}{' '}
          <button type="button" onClick={page.retry}>
            Retry
          </button>
        </small>
      )}
    </div>
  );
}

function browserControls(view: BrowserView, queued: boolean) {
  const { shell, pending, error } = view;
  const current = active(shell);
  const app = current?.runtime === 'browser' ? current : undefined;
  const paused = app?.state === 'paused';
  const syncing = pending === 'sync';
  const running = app?.state === 'running' && !!app.screenshot && pending !== 'stop' && !syncing && !error;
  const launching = queued || pending === 'start';
  const enhanced = launching || supportsInput(shell);
  const canResize = resizable(shell);
  return {
    current,
    app,
    paused,
    syncing,
    running,
    launching,
    enhanced,
    canResize,
    responsive: launching || canResize,
  };
}

function launchAvailability(view: BrowserView, revision: string | undefined, ready: boolean, dirty: boolean) {
  const { shell, pending, error } = view;
  const stale = shell && shell.revision !== revision;
  const unavailable = shell && (!shell.dap || !shell.adapters?.some((a) => a.id === 'browser'));
  const canStart =
    ready && !dirty && !!revision && !pending && !active(shell) && !stale && !unavailable && !(error && shell);
  return { stale, unavailable, canStart };
}

export function LiveBrowser({
  api,
  session,
  launchPage,
  initialLease,
  remember,
  ready,
  dirty,
  terminal,
}: Readonly<Props>) {
  const [path, setPath] = useState(launchPage ?? '');
  const [view, setView] = useState<BrowserView>({});
  const [actualSize, setActualSize] = useState(false);
  const [fixedDesktop, setFixedDesktop] = useState(false);
  const [size, setSize] = useState<Viewport>();
  const [queued, setQueued] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const lastResize = useRef<Viewport | undefined>(undefined);
  const [automatic, setAutomatic] = useState(true);
  const controller = useRef<BrowserSession | null>(null);
  const initial = useRef({ lease: initialLease, version: session.version });
  const { shell, pending, error } = view;
  const revision = session.review?.revision;
  const { current, app, paused, syncing, running, launching, enhanced, canResize, responsive } =
    browserControls(view, queued);
  const desired = fixedDesktop ? desktop : size;
  const viewport = viewportOf(app);
  const mismatch = !!desired && canResize && !dimensionsMatch(viewport, desired);
  const { stale, unavailable, canStart } = launchAvailability(view, revision, ready, dirty);
  const valid = scriptAllowed(extensions, path);
  const measure = useCallback((next: Viewport) => {
    setSize((old) => (dimensionsMatch(old, next) ? old : next));
  }, []);

  function launchStatus() {
    if (error) return null;
    if (current) return 'Another debugger is active. Stop it in Terminal first.';
    if (unavailable) return 'This host does not offer Chromium. You can still read HTML previews in Files.';
    if (stale)
      return shell?.debugOnly
        ? 'End this preview session to use your latest saved files.'
        : 'Terminal holds an older snapshot. End the shell there to use your saved files.';
    if (dirty) return 'Save or discard your edits before running an app.';
    if (!ready || !revision) return 'Your workspace must be ready for review to run an app.';
    if (path && !valid) return 'Use a workspace HTML, JavaScript, TypeScript or React entry file.';
    if (shell?.debug?.state === 'error') return 'The app failed to start. Check Terminal for details.';
    if (shell?.debugOnly) return 'Preview session open. End it to use a shell or a fresh snapshot.';
    if (shell) return 'Snapshot open. End the shell in Terminal when you are finished.';
    return null;
  }

  function refreshView() {
    lastResize.current = undefined;
    if (error) void controller.current?.refresh();
    else if (app?.state !== 'running')
      void controller.current?.connect(session.version, { lease: shell?.id });
    else controller.current?.send({ action: 'capture' });
  }

  useEffect(() => {
    const browser = new BrowserSession(api, session.id, (next) => {
      setView(next);
      if (!next.pending) remember(next.shell?.id);
    });
    controller.current = browser;
    const { lease, version } = initial.current;
    if (lease) void browser.connect(version, { lease });
    return () => {
      browser.dispose();
      controller.current = null;
    };
  }, [api, session.id, remember]);

  const interact = useCallback(
    (input: BrowserInput) => !!controller.current?.send({ action: 'browserInput', ...input }),
    [],
  );

  useEffect(() => {
    const update = () => {
      setVisible(!document.hidden);
      if (!document.hidden) controller.current?.resume();
    };
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    if (!queued || !size) return;
    setQueued(false);
    if (canStart && visible) {
      void controller.current?.connect(session.version, { revision, path, viewport: size });
    }
  }, [queued, size, canStart, visible, revision, path, session.version]);

  useEffect(() => {
    if (!mismatch) lastResize.current = undefined;
    if (!app || pending || error || !visible) return;
    const resize = mismatch && !paused && !dimensionsMatch(desired, lastResize.current);
    const readOnly = paused || (!automatic && !!app.screenshot);
    const refreshDelay = () => {
      if (resize) return 180;
      if (readOnly) return renewalDelay(shell?.idleTimeoutSeconds);
      return 1200;
    };

    const wait = refreshDelay();
    if (wait === undefined) return;
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      if (app.state === 'starting') void controller.current?.connect(session.version, { lease: shell?.id });
      else if (resize && desired) {
        if (interact({ operation: 'resize', ...desired })) lastResize.current = desired;
      } else controller.current?.send({ action: readOnly ? 'read' : 'capture' });
    }, wait);
    return () => window.clearTimeout(timer);
  }, [app, automatic, paused, pending, error, visible, mismatch, desired, session.version, shell, interact]);

  const inputStatus = () => {
    if (syncing) return 'Checking the current session…';
    if (paused || error) return undefined;
    if (launching) return 'Preparing the snapshot and starting Chromium…';
    return 'Opening the page…';
  };

  function launchForm() {
    return (
      <form
        className="browser-launcher"
        onSubmit={(event) => {
          event.preventDefault();
          if (canStart && valid) {
            setSize(undefined);
            setActualSize(false);
            setFixedDesktop(false);
            setQueued(true);
          }
        }}
      >
        <h2>
          <FiGlobe className="browser-symbol" /> Run a web app
        </h2>
        <p>
          Run scripts in an isolated copy of your saved files. Only configured services are reachable.
          Browser and Terminal share a temporary snapshot.
        </p>
        <fieldset disabled={!!pending || !!current || !!stale || !!unavailable}>
          <legend>Entry file</legend>
          {ready && <EntryPicker api={api} session={session} path={path} select={setPath} />}
        </fieldset>
        <output>{launchStatus()}</output>
        {pending && <progress aria-label="Preparing browser session" />}
        <div className="browser-actions">
          <button className="primary" type="submit" disabled={!canStart || !valid}>
            <FiPlay /> Run app
          </button>
          {error && shell && (
            <button type="button" disabled={!!pending} onClick={refreshView}>
              <FiRotateCw /> Check session
            </button>
          )}
          {shell?.debugOnly && !current && (
            <button
              type="button"
              disabled={!!pending}
              onClick={() => void controller.current?.endPreview()}
            >
              <FiSquare /> End preview session
            </button>
          )}
          {!shell && (
            <button
              type="button"
              disabled={!!pending || !ready}
              onClick={() => void controller.current?.connect(session.version)}
            >
              {pending === 'open' ? 'Opening…' : 'Open or resume snapshot'}
            </button>
          )}
          <button type="button" disabled={!!pending} onClick={() => terminal(valid ? path : undefined)}>
            <FiTerminal /> Terminal
          </button>
        </div>
      </form>
    );
  }

  function sizeControl() {
    if (responsive) {
      return (
        <button
          disabled={!running}
          aria-pressed={fixedDesktop}
          title={fixedDesktop ? 'Match the workspace pane' : 'Preview at 1280 × 720'}
          onClick={() => setFixedDesktop(!fixedDesktop)}
        >
          {fixedDesktop ? 'Fit pane' : 'Desktop'}
        </button>
      );
    }
    return (
      <button
        aria-pressed={actualSize}
        title="Show the page at full resolution"
        onClick={() => setActualSize(!actualSize)}
      >
        {actualSize ? 'Fit page' : '100%'}
      </button>
    );
  }

  return (
    <section className="live-browser" aria-label="Isolated browser">
      {error && !app && <p role="alert">{error}</p>}
      {!app && !launching ? launchForm() : (
        <>
          <fieldset className="browser-toolbar" aria-label="Browser controls">
            {enhanced && (
              <>
                <button
                  disabled={!running}
                  aria-label="Back"
                  title="Back"
                  onClick={() => interact({ operation: 'back' })}
                >
                  <FiArrowLeft />
                </button>
                <button
                  disabled={!running}
                  aria-label="Forward"
                  title="Forward"
                  onClick={() => interact({ operation: 'forward' })}
                >
                  <FiArrowRight />
                </button>
                <button
                  disabled={!running}
                  aria-label="Reload app"
                  title="Reload app"
                  onClick={() => interact({ operation: 'reload' })}
                >
                  <FiRotateCw />
                </button>
              </>
            )}
            <strong title={app?.path ?? path}>{app?.path ?? path}</strong>
            <button
              disabled={!app}
              onClick={() => terminal(app?.path)}
              aria-label="Open Terminal"
              title="Open Terminal"
            >
              <FiTerminal />
            </button>
            <button
              disabled={!app || pending === 'stop' || syncing}
              onClick={() => controller.current?.send({ action: 'stop' })}
            >
              <FiSquare /> Stop app
            </button>
          </fieldset>
          {launchPage && app && app.path !== launchPage && (
            <small>Stop the current app before running {launchPage}.</small>
          )}
          {stale && <small>This app is using an older snapshot.</small>}
          {paused && (
            <output>
              Paused in the debugger.{' '}
              <button
                disabled={!!pending || !!error}
                onClick={() => controller.current?.send({ action: 'continue' })}
              >
                Continue
              </button>
            </output>
          )}
          <BrowserViewport
            image={error || syncing ? undefined : app?.screenshot}
            error={error}
            retry={refreshView}
            viewport={viewport}
            onSize={measure}
            loading={inputStatus()}
            actualSize={actualSize}
            running={running}
            enhanced={enhanced}
            interact={interact}
            click={(x, y) => controller.current?.send({ action: 'click', x, y })}
          />
          <div className="browser-actions">
            {sizeControl()}
            {!error && (
              <button disabled={!app || !!pending} onClick={refreshView}>
                <FiCamera /> Refresh view
              </button>
            )}
            <label>
              <input
                type="checkbox"
                disabled={!running}
                checked={automatic}
                onChange={(e) => setAutomatic(e.target.checked)}
              />
              {error || paused ? 'Auto-refresh paused' : 'Auto-refresh'}
            </label>
          </div>
          <small className="browser-status">
            <span>{app?.screenshot ? viewport.width + ' × ' + viewport.height : 'Chromium'}</span>
            <span>Snapshot {(shell?.revision ?? revision)?.slice(0, 10)}</span>
            <span>{idleHint(shell?.idleTimeoutSeconds)}</span>
          </small>
        </>
      )}
    </section>
  );
}
