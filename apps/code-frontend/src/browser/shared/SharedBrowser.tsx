import { useCallback, useEffect, useState } from 'react';
import {
  FiArrowLeft,
  FiArrowRight,
  FiCheck,
  FiChevronRight,
  FiGlobe,
  FiLock,
  FiMonitor,
  FiPlus,
  FiRefreshCw,
  FiSquare,
  FiX,
  FiZoomIn,
  FiZoomOut,
  FiMousePointer,
} from 'react-icons/fi';
import type { BrowserTarget, CodeClient, SharedBrowserView } from '@gaia-framework/code-preview-client';
import { BrowserViewport } from '../BrowserViewport';
import type { Viewport } from '../session';
import { useBrowser } from './useBrowser';
import './shared.css';

type BrowserState = ReturnType<typeof useBrowser>;

function Launch({
  targets,
  send,
  busy,
  dirty,
  ready,
  error,
}: BrowserState & { dirty: boolean; ready: boolean }) {
  const [selected, select] = useState('');
  const [draft, set] = useState<Record<string, string>>({});
  const target = targets?.find((item) => item.id === selected) ?? targets?.[0];
  const address =
    target && (draft[target.id] ?? (target.kind === 'workspace' ? 'index.html' : target.origins?.[0]));
  const isProject = target?.kind === 'workspace';
  const disabled = !!error || !!busy || !target || (isProject && (dirty || !ready));
  return (
    <form
      className="browser-launcher"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        send({
          op: 'open',
          targetId: target.id,
          address: isProject || target.kind === 'private' ? address?.trim() : undefined,
        });
      }}
    >
      <FiGlobe className="browser-symbol" aria-hidden />
      <h2>Open a browser</h2>
      <p>
        {target?.kind === 'computer'
          ? 'Control an authorized private desktop. Only you can interact.'
          : 'You start in control. Give the agent access when you’re ready.'}
      </p>
      {!!targets?.length && (
        <label>
          Destination
          <select value={target?.id} onChange={(e) => select(e.target.value)} disabled={!!busy}>
            {targets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {target && (isProject || target.kind === 'private') && (
        <label>
          {isProject ? 'Saved entry file' : 'Website'}
          <input
            value={address ?? ''}
            required
            type={isProject ? 'text' : 'url'}
            autoComplete="off"
            disabled={!!busy}
            list={isProject ? undefined : 'approved-sites'}
            onChange={(e) => set({ ...draft, [target.id]: e.target.value })}
          />
          {!isProject && (
            <datalist id="approved-sites">
              {target.origins?.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
          )}
        </label>
      )}
      <small>
        {isProject && !ready
          ? 'The project preview will be ready when this turn finishes.'
          : isProject && dirty
            ? 'Save your changes before opening a workspace snapshot.'
            : target?.hint}
      </small>
      {target ? (
        <button className="primary" disabled={disabled}>
          {busy === 'open' ? 'Opening…' : 'Open browser'} <FiChevronRight />
        </button>
      ) : (
        <p role="status">{busy ? 'Checking destinations…' : 'No browsers available for this workspace.'}</p>
      )}
    </form>
  );
}

function Address({ session, send }: { session: SharedBrowserView; send: BrowserState['send'] }) {
  const [input, set] = useState<string>();
  const submit = (op: 'navigate' | 'newTab') => {
    if (send({ op, address: input?.trim() || session.address })) set(undefined);
  };
  return (
    <form
      className="shared-address"
      onSubmit={(e) => {
        e.preventDefault();
        submit('navigate');
      }}
    >
      <FiLock aria-hidden />
      <input
        type="url"
        aria-label="Website address"
        required
        autoComplete="off"
        value={input ?? session.address}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') set(undefined);
        }}
      />
      <button type="submit" title="Go" aria-label="Go">
        <FiArrowRight />
      </button>
      <button
        type="button"
        title="Open address in new tab"
        aria-label="Open address in new tab"
        onClick={() => submit('newTab')}
      >
        <FiPlus />
      </button>
    </form>
  );
}

function Viewer({ session, error, send, targets, busy }: BrowserState & { session: SharedBrowserView }) {
  const [confirm, ask] = useState(false);
  const [zoom, enlarge] = useState(false);
  const [viewport, resize] = useState<Viewport>();
  const measure = useCallback((next: Viewport) => {
    resize((old) => (old?.width === next.width && old.height === next.height ? old : next));
  }, []);
  const mine = session.controller === 'human';
  const supports = (op: string) => mine && !error && session.actions.includes(op);
  const blocked = !!busy || !!error;
  const page = JSON.stringify([session.version, session.address, session.tabs.find((tab) => tab.active)?.id]);
  const canResize = supports('resize') && !zoom && !blocked && !confirm;
  useEffect(() => {
    if (
      !canResize ||
      !viewport ||
      (Math.abs(session.width - viewport.width) < 2 && Math.abs(session.height - viewport.height) < 2)
    )
      return;
    const resizeTimer = setTimeout(() => send({ op: 'resize', ...viewport }), 300);
    return () => clearTimeout(resizeTimer);
  }, [viewport, session.width, session.height, canResize, send]);
  const target: BrowserTarget | undefined = targets?.find((t) => t.id === session.targetId);
  return (
    <>
      <div className="shared-controls">
        <span>
          <FiMonitor aria-hidden />
          {session.label}
        </span>
        {!mine && (
          <button
            type="button"
            className="primary"
            disabled={blocked}
            onClick={() => send({ op: 'takeover' })}
          >
            Take over
          </button>
        )}
        {supports('release') && session.agentAllowed && !confirm && (
          <button type="button" disabled={blocked} onClick={() => ask(true)}>
            <FiMousePointer /> Give control
          </button>
        )}
        <button
          type="button"
          aria-label="Stop browser"
          title="Stop browser"
          className="shared-stop"
          disabled={busy === 'close'}
          onClick={() => send({ op: 'close' })}
        >
          <FiSquare /> Stop
        </button>
      </div>
      {confirm && mine && !error && (
        <div className="shared-consent" role="group" aria-label="Give control to agent">
          <strong>Share this browser with the agent?</strong>
          <p>
            The agent can interact with this page on your next turn. Page content and screenshots can be sent
            to your model and saved in the run.
            {session.kind === 'chrome' &&
              ' All explicitly shared tabs stay available when you switch tabs or minimize Chrome.'}{' '}
            Keep passwords and sensitive actions under your control.
          </p>
          <div>
            <button onClick={() => ask(false)}>Cancel</button>
            <button
              className="primary"
              disabled={blocked}
              onClick={() => {
                ask(false);
                send({ op: 'release' });
              }}
            >
              <FiCheck /> Give control
            </button>
          </div>
        </div>
      )}
      {session.tabs.length > 1 && (
        <div className="shared-tabs" inert={blocked || confirm}>
          {session.tabs.map((tab) => (
            <div key={tab.id}>
              <button
                disabled={!supports('selectTab')}
                title={tab.title}
                aria-pressed={tab.active}
                onClick={() => send({ op: 'selectTab', tabId: tab.id })}
              >
                {tab.title}
              </button>
              {supports('closeTab') && (
                <button
                  aria-label={'Close ' + tab.title}
                  onClick={() => send({ op: 'closeTab', tabId: tab.id })}
                >
                  <FiX />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="shared-nav" inert={blocked || confirm}>
        {supports('back') && (
          <button aria-label="Back" onClick={() => send({ op: 'back' })}>
            <FiArrowLeft />
          </button>
        )}
        {supports('forward') && (
          <button aria-label="Forward" onClick={() => send({ op: 'forward' })}>
            <FiArrowRight />
          </button>
        )}
        {supports('reload') && (
          <button aria-label="Reload" onClick={() => send({ op: 'reload' })}>
            <FiRefreshCw />
          </button>
        )}
        {supports('navigate') ? (
          <Address key={page} session={session} send={send} />
        ) : (
          <span title={session.address}>{session.address || target?.label}</span>
        )}
        <button aria-label={zoom ? 'Fit page' : 'Actual size'} onClick={() => enlarge(!zoom)}>
          {zoom ? <FiZoomOut /> : <FiZoomIn />}
        </button>
      </div>
      <div role="status">
        {session.kind === 'chrome' &&
          (session.tabs.length > 1 ? session.tabs.length + ' shared tabs · ' : 'Shared tab · ')}
        {mine ? 'You have control' : 'Agent has control · Take over to interact'}
      </div>
      <BrowserViewport
        key={page}
        paused={confirm || (!!busy && !['text', 'key', 'scroll'].includes(busy))}
        image={session.jpeg}
        viewport={session}
        onSize={measure}
        error={error}
        retry={() => send({ op: 'list' })}
        actualSize={zoom}
        running={supports('click')}
        enhanced={supports('text')}
        shared
        interact={({ operation, ...rest }) => send({ op: operation, ...rest })}
        click={(x, y) => send({ op: 'click', x, y })}
      />
      <details className="shared-history">
        <summary>
          Browser activity <span>· {session.events.at(-1)?.title ?? session.label}</span>
        </summary>
        {session.events
          .slice()
          .reverse()
          .map((event) => (
            <p key={event.id}>
              <time>{new Date(event.at).toLocaleTimeString()}</time>{' '}
              {event.actor === 'human' ? 'You' : 'Agent'} · {event.title}
            </p>
          ))}
      </details>
    </>
  );
}

interface Props {
  api: CodeClient;
  task: string;
  dirty: boolean;
  ready: boolean;
  refresh: () => void;
  localPreview?: () => void;
}

export function SharedBrowser({ api, task, dirty, ready, refresh, localPreview }: Props) {
  const state = useBrowser(api, task);
  const id = state.session?.id;
  const controller = state.session?.controller;
  useEffect(() => {
    if (state.targets) refresh();
  }, [id, controller, refresh, state.targets]);
  return (
    <div className="live-browser shared-browser">
      {state.session ? (
        <Viewer {...state} session={state.session} key={state.session.id + ':' + state.session.version} />
      ) : (
        <>
          {state.error && (
            <div role="alert">
              {state.error} <button onClick={() => state.send({ op: 'list' })}>Refresh</button>
            </div>
          )}
          <Launch {...state} ready={ready} dirty={dirty} />
          {state.targets && !state.error && (
            <button
              className="shared-local"
              disabled={!!state.busy}
              onClick={() => state.send({ op: 'list' })}
            >
              <FiRefreshCw /> Refresh connections
            </button>
          )}
          {localPreview && (
            <button className="shared-local" onClick={localPreview}>
              Open standalone app preview
            </button>
          )}
        </>
      )}
    </div>
  );
}
