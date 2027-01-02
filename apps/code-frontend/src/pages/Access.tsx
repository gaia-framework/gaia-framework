import { useBrowserDevice } from '../state/useBrowserDevice';
import { clearTabEdits } from '../state/tabDraft';
import { clearQuestionDrafts } from '@gaia-framework/code-preview-client/react';
import { InterruptedDraft } from '../state/drafts';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { FiChevronRight } from 'react-icons/fi';
import { usePairingTarget } from '../state/usePairingTarget';
import { accessMessage, CodeClient, trustedCodeOrigin } from '@gaia-framework/code-preview-client';

// Static deployments have a build-time destination. Packaged deployments
// navigate through a fixed path whose destination is configured by the operator.
const buildOrigin = trustedCodeOrigin(import.meta.env.VITE_GAIA_ASSISTANT_ORIGIN);
const mark = new URL('../gaia.svg', import.meta.url).href;

function makeClient(token: string) {
  return new CodeClient({
    request: async (path, init) => {
      const headers = new Headers(init.headers);
      if (token) headers.set('Authorization', 'Bearer ' + token);
      const res = await fetch('/api/v1' + path, { ...init, headers, credentials: 'omit', redirect: 'error' });
      if (
        token &&
        (res.status === 401 ||
          (res.status === 403 && (path === '/code/capabilities' || path === '/code/renew'))) &&
        token === sessionStorage.getItem('gaia-code')
      )
        window.dispatchEvent(new Event('code-access-ended'));
      return res;
    },
  });
}

function storeExpiry({ expiresAt, renewable }: { expiresAt: string; renewable?: boolean }) {
  const expires = Date.parse(expiresAt);
  sessionStorage.setItem('code-expiry', String(expires));
  if (renewable) {
    const lead = Math.min(300000, (expires - Date.now()) / 2);
    sessionStorage.setItem('code-renew-at', String(expires - lead));
  } else {
    sessionStorage.removeItem('code-renew-at');
  }
}

type AccessProps = {
  Studio: ComponentType<{
    drafts: InterruptedDraft;
    expiryWarning?: number;
    running: (value: boolean) => void;
    api: CodeClient;
    trusted?: boolean;
    logout: () => void;
    toggle: () => void;
    light: boolean;
  }>;
};

export function Access(props: Readonly<AccessProps>) {
  try {
    window.sessionStorage.getItem('gaia-code');
    window.localStorage.getItem('code-theme');
  } catch {
    return (
      <div className="app studio">
        <main className="pair">
          <img src={mark} alt="" />
          <h1>Storage is blocked</h1>
          <p>Allow site data for GAIA Code in your browser, then reload to connect.</p>
          <button type="button" className="primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </main>
      </div>
    );
  }
  return <Pairing {...props} />;
}

function Pairing({ Studio }: Readonly<AccessProps>) {
  const [drafts] = useState(() => new InterruptedDraft());
  const [token, setToken] = useState(() => sessionStorage.getItem('gaia-code') || '');
  const [discarded, setDiscarded] = useState(false);
  const [expired, setExpired] = useState(false);
  const [expiryWarning, setExpiryWarning] = useState<number>();
  const taskActive = useRef(false);
  const running = useCallback((value: boolean) => {
    taskActive.current = value;
  }, []);
  const [code, setCode] = useState(''),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const [light, setLight] = useState(() => localStorage.getItem('code-theme') === 'light');
  const api = useMemo(() => makeClient(token), [token]);
  useEffect(() => {
    if (!token) return;
    let activeAt = Date.now();
    let nextAttempt = 0;
    let pending = false;
    let timer: number;
    const request = new AbortController();
    const valid = () => !request.signal.aborted && sessionStorage.getItem('gaia-code') === token;
    async function check() {
      if (!valid() || pending) return;
      window.clearTimeout(timer);
      const now = Date.now();
      const expires = Number(sessionStorage.getItem('code-expiry'));
      if (!Number.isFinite(expires) || !expires) return;
      if (expires <= now) {
        window.dispatchEvent(new Event('code-access-ended'));
        return;
      }
      const renewAt = Number(sessionStorage.getItem('code-renew-at'));
      const eligible = taskActive.current || (document.visibilityState === 'visible' && now - activeAt < 300000);
      if (eligible && renewAt && now >= Math.max(renewAt, nextAttempt)) {
        pending = true;
        nextAttempt = now + 15000;
        try {
          const result = await api.renew(AbortSignal.any([request.signal, AbortSignal.timeout(10000)]));
          if (!valid()) return;
          storeExpiry(result);
          setExpiryWarning(undefined);
        } catch {
          // A connection failure is not a sign-out. Retry only the idempotent extension.
        } finally {
          pending = false;
        }
        if (valid()) timer = window.setTimeout(check, 1000);
        return;
      }
      setExpiryWarning(expires - now <= 120000 && (!renewAt || nextAttempt > now) ? expires : undefined);
      timer = window.setTimeout(check, Math.min(10000, expires - now));
    }
    function interact() {
      const idle = Date.now() - activeAt >= 300000;
      activeAt = Date.now();
      if (idle) void check();
    }
    function resume() {
      if (document.hidden) return;
      activeAt = Date.now();
      nextAttempt = 0;
      void check();
    }
    document.addEventListener('pointerdown', interact);
    document.addEventListener('keydown', interact);
    document.addEventListener('wheel', interact, { passive: true });
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    void check();
    return () => {
      request.abort();
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', interact);
      document.removeEventListener('keydown', interact);
      document.removeEventListener('wheel', interact);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
    };
  }, [api, token]);
  const origin = usePairingTarget(!token);
  const [popup, setPopup] = useState<{ peer: Window; state: string }>();
  const [popupError, setPopupError] = useState(false);
  function startSignIn() {
    if (!origin || busy || popup) return;
    setPopupError(false);
    setError(false);
    const destination = buildOrigin && origin === buildOrigin ? buildOrigin + '/code?pair=window' : '/pair-assistant';
    const peer = window.open(destination, '_blank', 'popup,width=680,height=760');
    if (!peer) {
      setPopupError(true);
      return;
    }
    setPopup({ peer, state: crypto.randomUUID() });
  }
  const login = useCallback((t: string) => {
    if (!t) {
      clearTabEdits(sessionStorage);
      clearQuestionDrafts();
      sessionStorage.removeItem('code-selection');
      history.replaceState(null, '', location.pathname);
    }
    if (t) sessionStorage.setItem('gaia-code', t);
    else sessionStorage.removeItem('gaia-code');
    setExpiryWarning(undefined);
    if (!t) {
      sessionStorage.removeItem('code-expiry');
      sessionStorage.removeItem('code-renew-at');
    }
    setToken(t);
    setCode('');
    setError(false);
  }, []);
  const clearDevice = useCallback(() => {
    drafts.clear();
    setExpired(false);
    login('');
  }, [drafts, login]);
  const trust = useBrowserDevice(!!token, clearDevice);
  const [remember, setRemember] = useState(false);
  const enroll = trust.begin;
  const exchange = useCallback(
    async (value: string) => {
      setError(false);
      setBusy(true);
      try {
        const result = await api.exchange(value);
        if (remember) {
          await enroll(makeClient(result.token));
          setCode('');
          setRemember(false);
        } else {
          storeExpiry(result);
          login(result.token);
        }
      } catch {
        setError(true);
      } finally {
        setBusy(false);
      }
    },
    [api, login, enroll, remember],
  );
  useEffect(() => {
    if (!popup || !origin || token) return;
    const { peer, state } = popup;
    const end = () => {
      setPopup(undefined);
      setPopupError(true);
    };
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== peer) return;
      if (accessMessage(event, peer, origin, 'gaia.code.response') !== state) return;
      window.removeEventListener('message', receive);
      setPopup(undefined);
      if (typeof event.data.code === 'string' && event.data.code.length <= 100)
        void exchange(event.data.code);
    };
    const timer = setInterval(() => {
      if (peer.closed) {
        end();
        return;
      }
      peer.postMessage({ type: 'gaia.code.request', state }, origin);
    }, 500);
    const limit = setTimeout(end, 180000);
    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
      clearTimeout(limit);
      clearInterval(timer);
    };
  }, [origin, popup, token, exchange]);
  useEffect(() => {
    if (!token) return;
    const expire = () => {
      setDiscarded(false);
      setExpired(true);
      login('');
    };
    window.addEventListener('code-access-ended', expire);
    return () => window.removeEventListener('code-access-ended', expire);
  }, [login, token]);
  function content() {
    if (token || trust.api) return (
        <Studio
          expiryWarning={expiryWarning}
          running={running}
          drafts={drafts}
          api={trust.api ?? api}
          trusted={!!trust.api}
          logout={() => {
            if (trust.api) {
              void trust.forget();
              return;
            }
            drafts.clear();
            setExpired(false);
            void api.logout().catch(() => {});
            login('');
          }}
          toggle={() => {
            setLight(!light);
            localStorage.setItem('code-theme', light ? 'dark' : 'light');
          }}
          light={light}
        />
    );
    if (trust.phase !== 'pair') return <Reconnect trust={trust} />;
    return pairingForm();
  }

  function pairingForm() {
    return (
      <form
        className="pair"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!busy && !popup && code.trim()) await exchange(code.trim());
        }}
      >
        <img src={mark} alt="" />
        <h1>{expired ? 'Reconnect GAIA Code' : 'Connect GAIA Code'}</h1>
        {expired && <p><output>Pair again to return to your workspace. Your tasks are saved.</output></p>}
        {expired && drafts.hasEdits && !discarded && (
          <>
            <p>
              Unsaved edits are held in this tab. Reconnect with the same account and access to recover
              them.
            </p>
            <button
              type="button"
              onClick={() => {
                if (window.confirm('Discard unsaved edits in this tab?')) {
                  drafts.clear();
                  setDiscarded(true);
                }
              }}
            >
              Discard unsaved edits
            </button>
          </>
        )}
        {trust.notice && <output>{trust.notice}</output>}
        {trust.idleDays && (
          <div>
            <label className="stay-signed">
              <input type="checkbox" checked={remember} disabled={busy || !!popup}
                onChange={event => setRemember(event.target.checked)} />
              {'Stay signed in on this browser'}
            </label>
            <p className="trust-hint">For a private browser. Confirm in Assistant once. Expires after {trust.idleDays} inactive days.</p>
          </div>
        )}
        {origin && origin !== location.origin && (
          <>
            <button type="button" className="primary" onClick={startSignIn} disabled={busy || !!popup}>
              {popup ? 'Waiting for approval…' : 'Sign in with GAIA'} <FiChevronRight />
            </button>
            {popup && (
              <button
                type="button"
                onClick={() => {
                  popup.peer.close();
                  setPopup(undefined);
                }}
              >
                Cancel sign-in
              </button>
            )}
            {popupError && (
              <p role="alert">Sign-in window unavailable. Allow pop-ups or use a pairing code.</p>
            )}
          </>
        )}
        <p>
          {origin ? 'Or use a pairing code. ' : ''}In GAIA Assistant on the web, open <b>Code → Devices</b> and choose <b>Pair GAIA Code</b>.
          Enter the one-time code to access your approved repositories.
        </p>
        <label htmlFor="pair">Pairing code</label>
        <input
          id="pair"
          type="password"
          autoComplete="off"
          readOnly={busy}
          aria-invalid={error}
          aria-describedby={error ? 'pair-error' : undefined}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setError(false);
          }}
        />
        {error && <p role="alert" id="pair-error">Pairing failed. Check the server and request a fresh code.</p>}
        <button type="submit" disabled={!code.trim() || busy || !!popup} className={origin ? undefined : 'primary'}>
          {busy ? 'Connecting…' : 'Connect'} <FiChevronRight />
        </button>
      </form>
    );
  }
  return <div className={'app studio ' + (light ? 'light' : '')}>{content()}</div>;
}

function Reconnect({ trust }: Readonly<{ trust: ReturnType<typeof useBrowserDevice> }>) {
  const labels: Partial<Record<typeof trust.phase, string>> = { pending: 'Check approval', idle: 'Continue' };
  const label = labels[trust.phase] ?? 'Retry';
  return (
    <main className="pair">
      <img src={mark} alt="" />
      {trust.phase === 'pending' && <>
        <h1>Confirm this browser</h1>
        <p>Open Code → Devices → Paired devices in GAIA Assistant. Approve only if the code matches.</p>
        <output className="device-code">{trust.code}</output>
        <p>The request expires in five minutes. You can leave this tab open.</p>
      </>}
      {trust.phase === 'idle' && <h1>Return to your workspace</h1>}
      {trust.phase === 'offline' && <>
        <h1>Can’t reconnect</h1>
        <p>Check your connection and unlock this browser. Your tasks are saved.</p>
      </>}
      {trust.phase === 'verify' && <>
        <h1>Review device access</h1>
        <p>Check your workspace permissions in GAIA Assistant. Open Code → Devices → Paired devices and choose Verify again.</p>
      </>}
      {trust.phase === 'forgetting' || trust.phase === 'restoring'
        ? <output>{trust.phase === 'forgetting' ? 'Signing out…' : 'Reconnecting to GAIA Code…'}</output>
        : <>
          <button className="primary" type="button" onClick={() => void trust.reconnect()}>
            {label}
          </button>
          <button type="button" onClick={() => void trust.forget()}>
            {trust.phase === 'pending' ? 'Cancel pairing' : 'Sign out and forget this device'}
          </button>
        </>}
    </main>
  );
}
