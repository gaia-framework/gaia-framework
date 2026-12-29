import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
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
import { ChromeSetup } from './ChromeSetup';
import { useBrowser } from './useBrowser';
import { viewScope } from './viewScope';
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
  const [checked, markChecked] = useState(false);
  const target = selected ? targets?.find((item) => item.id === selected) : targets?.[0];
  const address =
    target && (draft[target.id] ?? (target.kind === 'workspace' ? 'index.html' : target.origins?.[0]));
  const isProject = target?.kind === 'workspace';
  const isDesktop = target?.kind === 'computer';
  const DestinationIcon = isDesktop ? FiMonitor : FiGlobe;
  const openLabel = isDesktop ? 'Open desktop' : 'Open browser';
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
      <DestinationIcon className="browser-symbol" aria-hidden />
      <h2>{isDesktop ? 'Open a private desktop' : 'Open a browser'}</h2>
      {target && (
        <p>
          {isDesktop
            ? 'Only you can interact with this desktop while you have control.'
            : 'You start in control. Give the agent access when you’re ready.'}
        </p>
      )}
      {!!targets?.length && (
        <label>
          Destination
          <select value={target?.id ?? ''} onChange={(e) => select(e.target.value)} disabled={!!busy}>
            {!target && (
              <option value="" disabled>
                Choose a destination
              </option>
            )}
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
      {target && (
        <small>
          {isProject && !ready
            ? 'The project preview will be ready when this turn finishes.'
            : isProject && dirty
              ? 'Save your changes before opening a workspace snapshot.'
              : target.hint}
        </small>
      )}
      {target ? (
        <button type="submit" className="primary" disabled={disabled}>
          {busy === 'open' ? 'Opening…' : openLabel} <FiChevronRight />
        </button>
      ) : (
        !error && (
          <p role="status">
            {busy
              ? 'Checking destinations…'
              : targets?.length
                ? 'The previous destination is no longer available.'
                : 'No browsers available for this workspace.'}
          </p>
        )
      )}
      <ChromeSetup
        checked={checked && !error && !busy}
        desktops={targets?.filter((item) => item.kind === 'chrome')}
      />
      {targets && !error && (
        <button
          className="shared-local"
          type="button"
          disabled={!!busy}
          onClick={() => {
            if (!send({ op: 'list' })) return;
            // A refresh can reorder the list. Keep the destination the user saw.
            if (target) select(target.id);
            markChecked(true);
          }}
        >
          <FiRefreshCw aria-hidden /> {busy === 'list' ? 'Refreshing…' : 'Refresh connections'}
        </button>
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

function Viewer({
  session,
  error,
  send,
  targets,
  busy,
  scope,
}: BrowserState & { session: SharedBrowserView; scope: ReturnType<typeof viewScope> }) {
  const [handoffPage, ask] = useState<string>();
  const giveControl = useRef<HTMLButtonElement>(null);
  const cancelControl = useRef<HTMLButtonElement>(null);
  const consentText = useId();
  const [zoom, enlarge] = useState(false);
  const [viewport, resize] = useState<Viewport>();
  const measure = useCallback((next: Viewport) => {
    resize((old) => (old?.width === next.width && old.height === next.height ? old : next));
  }, []);
  const mine = session.controller === 'human';
  const isDesktop = session.kind === 'computer';
  const stopLabel = isDesktop ? 'Stop desktop control' : 'Stop browser';
  const supports = (op: string) => mine && !error && session.actions.includes(op);
  const blocked = !!busy || !!error;
  const { activeTab, page } = scope;
  const confirm = handoffPage === page && supports('release') && session.agentAllowed;
  // Returning to an earlier tab group must not reopen its confirmation.
  if (handoffPage !== undefined && !confirm) ask(undefined);
  useLayoutEffect(() => {
    if (confirm) cancelControl.current?.focus();
  }, [confirm]);

  function cancelHandoff() {
    ask(undefined);
    giveControl.current?.focus();
  }

  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A remote tab switch can select a tab outside a compact pane. Reveal
    // it horizontally, without focusing it or scrolling the conversation.
    const strip = tabStrip.current;
    const current = strip?.querySelector('[aria-pressed="true"]');
    if (!strip || !current) return;
    const { left, right } = current.getBoundingClientRect();
    const area = strip.getBoundingClientRect();
    if (left < area.left) strip.scrollLeft += left - area.left;
    else if (right > area.right) strip.scrollLeft += right - area.right;
  }, [activeTab, session.tabs.length]);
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
        {supports('release') && session.agentAllowed && (
          <button
            type="button"
            ref={giveControl}
            aria-expanded={confirm}
            disabled={blocked}
            onClick={() => ask(confirm ? undefined : page)}
          >
            <FiMousePointer /> Give control
          </button>
        )}
        <button
          type="button"
          aria-label={stopLabel}
          title={stopLabel}
          className="shared-stop"
          disabled={busy === 'close'}
          onClick={() => send({ op: 'close' })}
        >
          <FiSquare /> Stop
        </button>
      </div>
      {confirm && (
        <div
          className="shared-consent"
          role="group"
          aria-label="Give control to agent"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              cancelHandoff();
            }
          }}
        >
          <strong>Share this browser with the agent?</strong>
          <p id={consentText}>
            The agent can interact with this page on your next turn. Page content and screenshots can be sent
            to your model and saved in the run.
            {session.kind === 'chrome' &&
              ' All shared tabs stay available when you switch tabs or minimize Chrome.'}{' '}
            Keep passwords and sensitive actions under your control.
          </p>
          {session.kind === 'chrome' && (
            <ul aria-label="Tabs shared with the agent">
              {session.tabs.map((tab) => (
                <li key={tab.id}>{tab.title || 'Untitled tab'}</li>
              ))}
            </ul>
          )}
          <div>
            <button type="button" ref={cancelControl} aria-describedby={consentText} onClick={cancelHandoff}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={blocked}
              onClick={() => {
                ask(undefined);
                send({ op: 'release' });
              }}
            >
              <FiCheck aria-hidden /> Confirm handoff
            </button>
          </div>
        </div>
      )}
      {session.tabs.length > 1 && (
        <div
          ref={tabStrip}
          className="shared-tabs"
          role="group"
          aria-label="Browser tabs"
          inert={!!error || confirm}
        >
          {session.tabs.map((tab) => (
            <div key={tab.id}>
              <button
                disabled={!supports('selectTab')}
                aria-disabled={!!busy || !supports('selectTab')}
                title={tab.title}
                aria-pressed={tab.active}
                onClick={() => !busy && !tab.active && send({ op: 'selectTab', tabId: tab.id })}
              >
                {tab.title || 'Untitled tab'}
              </button>
              {supports('closeTab') && (
                <button
                  aria-label={'Close ' + (tab.title || 'untitled tab')}
                  disabled={!!busy}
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
        running={supports('click') && !confirm}
        enhanced={supports('text')}
        shared={isDesktop ? 'desktop' : 'browser'}
        interact={({ operation, ...rest }) => send({ op: operation, ...rest })}
        click={(x, y) => send({ op: 'click', x, y })}
      />
      <details className="shared-history">
        <summary>
          {isDesktop ? 'Desktop activity' : 'Browser activity'}{' '}
          <span>· {session.events.at(-1)?.title ?? session.label}</span>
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
  const scope = state.session && viewScope(state.session);
  const id = scope?.viewer;
  const controller = state.session?.controller;
  useEffect(() => {
    if (state.targets) refresh();
  }, [id, controller, refresh, state.targets]);
  return (
    <div className="live-browser shared-browser">
      {state.session && scope ? (
        <Viewer {...state} session={state.session} key={scope.viewer} scope={scope} />
      ) : (
        <>
          {state.error && (
            <div role="alert">
              {state.error} <button onClick={() => state.send({ op: 'list' })}>Refresh</button>
            </div>
          )}
          <Launch {...state} ready={ready} dirty={dirty} />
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
