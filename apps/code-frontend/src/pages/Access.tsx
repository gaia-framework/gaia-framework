import { clearTabEdits } from '../tabDraft';
import { InterruptedDraft } from '../drafts';
import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { FiChevronRight } from 'react-icons/fi';
import { trustedCodeOrigin, accessMessage, CodeClient } from '@gaia-framework/code-preview-client';

const mark = new URL('../gaia.svg', import.meta.url).href;

function makeClient(token: string) {
  return new CodeClient({
    request: async (path, init) => {
      const headers = new Headers(init.headers);
      if (token) headers.set('Authorization', 'Bearer ' + token);
      const res = await fetch('/api/v1' + path, { ...init, headers, credentials: 'omit', redirect: 'error' });
      if (
        token &&
        (res.status === 401 || (res.status === 403 && path === '/code/capabilities')) &&
        token === sessionStorage.getItem('gaia-code')
      )
        window.dispatchEvent(new Event('code-access-ended'));
      return res;
    },
  });
}

export function Access({
  Studio,
}: {
  Studio: ComponentType<{
    drafts: InterruptedDraft;
    api: CodeClient;
    logout: () => void;
    toggle: () => void;
    light: boolean;
  }>;
}) {
  const [drafts] = useState(() => new InterruptedDraft());
  const [token, set] = useState(sessionStorage.getItem('gaia-code') || '');
  const [discarded, discard] = useState(false);
  const [expired, ended] = useState(false);
  const [expiryWarning, alertSoon] = useState<number>();
  useEffect(() => {
    if (!token) return;
    const expires = Number(sessionStorage.getItem('code-expiry'));
    if (!Number.isFinite(expires) || !expires) return;
    const timer = setTimeout(() => alertSoon(expires), Math.max(0, expires - Date.now() - 300000));
    return () => clearTimeout(timer);
  }, [token]);
  const [code, input] = useState(''),
    [error, warn] = useState(false),
    [busy, setBusy] = useState(false);
  const [light, theme] = useState(localStorage.getItem('code-theme') === 'light');
  const api = useMemo(() => makeClient(token), [token]);
  const origin = trustedCodeOrigin(import.meta.env.VITE_GAIA_ASSISTANT_ORIGIN);
  const [popup, setPopup] = useState<{ peer: Window; state: string }>();
  const [popupError, setPopupError] = useState(false);
  function startSignIn() {
    if (!origin || busy || popup) return;
    setPopupError(false);
    warn(false);
    const peer = window.open(origin + '/code', '_blank', 'popup,width=680,height=760');
    if (!peer) {
      setPopupError(true);
      return;
    }
    setPopup({ peer, state: crypto.randomUUID() });
  }
  const login = useCallback((t: string) => {
    if (!t) {
      clearTabEdits(sessionStorage);
      sessionStorage.removeItem('code-selection');
      history.replaceState(null, '', location.pathname);
    }
    if (t) sessionStorage.setItem('gaia-code', t);
    else sessionStorage.removeItem('gaia-code');
    alertSoon(undefined);
    if (!t) sessionStorage.removeItem('code-expiry');
    set(t);
    input('');
    warn(false);
  }, []);
  const exchange = useCallback(
    async (value: string) => {
      setBusy(true);
      try {
        const result = await api.exchange(value);
        sessionStorage.setItem('code-expiry', String(Date.parse(result.expiresAt)));
        login(result.token);
      } catch {
        warn(true);
      } finally {
        setBusy(false);
      }
    },
    [api, login],
  );
  useEffect(() => {
    if (!popup || !origin || token) return;
    const { peer, state } = popup;
    const end = () => {
      setPopup(undefined);
      setPopupError(true);
    };
    const receive = (event: MessageEvent) => {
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
    const expire = () => {
      discard(false);
      ended(true);
      login('');
    };
    window.addEventListener('code-access-ended', expire);
    return () => window.removeEventListener('code-access-ended', expire);
  }, [login]);
  return (
    <div className={'app studio ' + (light ? 'light' : '')}>
      {token ? (
        <>
          {expiryWarning !== undefined && (
            <div className="expiry-notice" role="alert">
              Session ends at {new Date(expiryWarning).toLocaleTimeString()}. Save your edits before
              reconnecting.
            </div>
          )}
          <Studio
            drafts={drafts}
            api={api}
            logout={() => {
              drafts.clear();
              ended(false);
              void api.logout().catch(() => {});
              login('');
            }}
            toggle={() => {
              theme(!light);
              localStorage.setItem('code-theme', light ? 'dark' : 'light');
            }}
            light={light}
          />
        </>
      ) : (
        <form
          className="pair"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!busy && !popup && code.trim()) await exchange(code.trim());
          }}
        >
          <img src={mark} alt="" />
          <h1>{expired ? 'Reconnect GAIA Code' : 'Connect GAIA Code'}</h1>
          {expired && (
            <p role="status">This session has ended. Pair again to continue. Your tasks are saved.</p>
          )}
          {expired && drafts.pending && !discarded && (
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
                    discard(true);
                  }
                }}
              >
                Discard unsaved edits
              </button>
            </>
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
            {origin ? 'Or use a pairing code. ' : ''}In GAIA, open Code and choose <b>Pair GAIA Code</b>.
            Enter the one-time code to access your approved repositories.
          </p>
          <label htmlFor="pair">Pairing code</label>
          <input
            id="pair"
            type="password"
            autoComplete="off"
            autoFocus={!origin}
            value={code}
            onChange={(e) => input(e.target.value)}
          />
          {error && <p role="alert">Pairing failed. Check the server and request a fresh code.</p>}
          <button disabled={!code.trim() || busy || !!popup} className={origin ? undefined : 'primary'}>
            Connect <FiChevronRight />
          </button>
        </form>
      )}
    </div>
  );
}
