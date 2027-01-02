import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodeClient } from '@gaia-framework/code-preview-client';
import { BrowserDevice, codeTransport, enrollBrowser, readBrowser, sendRemovals } from './browserDevice';
import { clearTabEdits } from './tabDraft';

type Phase = 'pair' | 'restoring' | 'pending' | 'ready' | 'idle' | 'offline' | 'verify' | 'forgetting';
const waiting = 'Signed out here. Remote removal will retry online. You can also remove this device in Assistant.';
function available() {
  try { return window.isSecureContext && !!window.indexedDB && !!crypto.subtle; }
  catch { return false; }
}

function retainDraft() {
  window.dispatchEvent(new Event('code-access-ended'));
}

function bindTab(id: string) {
  if (sessionStorage.getItem('code-device') === id) return;
  clearTabEdits(sessionStorage);
  sessionStorage.setItem('code-device', id);
  sessionStorage.setItem('code-stash', crypto.randomUUID());
  sessionStorage.setItem('code-selection', localStorage.getItem('code-last-' + id) ?? '');
}

function unbind() {
  sessionStorage.removeItem('code-device');
  sessionStorage.removeItem('code-stash');
}

export function useBrowserDevice(temporary: boolean, clear: () => void) {
  const [phase, setPhase] = useState<Phase>(() => temporary || !available() ? 'pair' : 'restoring');
  const [notice, setNotice] = useState('');
  const [idleDays, setIdleDays] = useState<number>();
  const activeAt = useRef(Date.now());
  const current = useRef<BrowserDevice | undefined>(undefined);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const forget = useCallback(async (removed = false) => {
    const device = current.current;
    current.current = undefined;
    unbind();
    clear();
    setPhase('forgetting');
    try {
      const delivered = await device?.forget(removed);
      if (delivered === false) setNotice(waiting);
      else setNotice(removed ? 'This device is no longer paired. Connect again to continue.' : '');
    } catch {
      setNotice('Could not finish removing this device. Remove it in Assistant and clear site data.');
    } finally {
      setPhase('pair');
    }
  }, [clear]);
  const reconnect = useCallback(() => {
    const device = current.current;
    if (!device) return Promise.resolve();
    activeAt.current = Date.now();
    pending.current ??= device.access().then(() => {
      if (current.current !== device) return;
      bindTab(device.id);
      setPhase('ready');
    }).catch(async (error: unknown) => {
      if (current.current !== device) return;
      const status = (error as {status?: number})?.status;
      if (status === 401) await forget(true);
      else if (status === 409 && device.pending) setPhase('pending');
      else {
        retainDraft();
        setPhase(status === 403 ? 'verify' : 'offline');
      }
    }).finally(() => { pending.current = undefined; });
    return pending.current;
  }, [forget]);
  useEffect(() => {
    if (temporary || !available()) return;
    let mounted = true;
    const deliver = () => {
      void sendRemovals().then(ok => {
        if (!mounted) return;
        if (ok) setNotice(value => value === waiting ? '' : value);
        else setNotice(waiting);
      }).catch(() => {});
    };
    deliver();
    void codeTransport().devicePolicy().then(policy => {
      if (mounted && policy.enabled) setIdleDays(policy.idleDays);
    }).catch(() => {});
    void readBrowser().then(device => {
      if (!mounted) return;
      current.current = device;
      if (device) void reconnect();
      else {
        unbind();
        setPhase('pair');
      }
    }).catch(() => {
      if (mounted) {
        setIdleDays(undefined);
        setPhase('pair');
        setNotice('Browser storage is unavailable. You can still pair temporarily.');
      }
    });
    function otherTab(event: StorageEvent) {
      if (event.key !== 'code-forgotten' || current.current?.id !== event.newValue) return;
      current.current = undefined;
      unbind();
      clear();
      setPhase('pair');
    }
    window.addEventListener('storage', otherTab);
    window.addEventListener('online', deliver);
    return () => {
      mounted = false;
      window.removeEventListener('storage', otherTab);
      window.removeEventListener('online', deliver);
    };
  }, [temporary, clear, reconnect]);

  useEffect(() => {
    if (!['idle', 'pending', 'offline', 'ready', 'verify'].includes(phase)) return;
    function interact() {
      activeAt.current = Date.now();
      if (phase === 'idle') void reconnect();
    }
    const activity = ['pointerdown', 'keydown', 'wheel', 'pointermove'];
    for (const name of activity) document.addEventListener(name, interact, { passive: true });
    function foreground() {
      if (!document.hidden) void reconnect();
    }
    const timer = phase === 'pending' ? window.setInterval(foreground, 4000) : undefined;
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('online', foreground);
    window.addEventListener('focus', foreground);
    return () => {
      for (const name of activity) document.removeEventListener(name, interact);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('online', foreground);
      window.removeEventListener('focus', foreground);
    };
  }, [phase, reconnect]);

  const begin = useCallback(async (client: CodeClient) => {
    try {
      current.current = await enrollBrowser(client);
      setPhase('pending');
      setNotice('');
    } catch (error) {
      await client.logout().catch(() => {});
      throw error;
    }
  }, []);
  const api = useMemo(() => {
    if (phase !== 'ready') return;
    const device = current.current!;
    return codeTransport(async () => {
      // A visible but unattended dashboard polls for progress. Never let that
      // polling renew an idle installation. Restore on the next interaction.
      if (device.needsProof && Date.now() - activeAt.current > 300000) {
        if (device === current.current) {
          retainDraft();
          setPhase('idle');
        }
        throw new Error('Waiting for interaction');
      }
      try { return await device.access(); }
      catch (error) {
        if (device === current.current) void reconnect();
        throw error;
      }
    }, (status, value, path, verification) => {
      if (device !== current.current) return;
      if (verification && path !== '/code/capabilities') {
        window.dispatchEvent(new Event('code-verification-needed'));
        return;
      }
      if ((status !== 401 && !(status === 403 && path === '/code/capabilities'))) return;
      // Refresh interactive state only. Never retry the rejected operation.
      if (device.invalidate(value)) {
        retainDraft();
        setPhase('restoring');
        void reconnect();
      }
    });
  }, [phase, reconnect]);
  return { phase, api, begin, forget, reconnect, idleDays, notice, code: current.current?.pending?.verificationCode };
}
