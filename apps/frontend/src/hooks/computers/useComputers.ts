import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Computer, ComputerLifecycleAction, PersonalComputerOffer } from '@gaia-framework/browser-sdk';
import { config } from '../../config/config';
import { useAuth } from '../useAuth';
import { useServices } from '../useServices';
import type { ComputersService } from '../../services/ComputersService';
import {
  beginComputerLifecycleRequest, completeComputerLifecycleRequest, computerLifecycleNamespace,
  readComputerLifecycleRequests, type ComputerLifecycleRequest
} from './ComputerLifecycleRequests';

interface ComputerView {
  scope: string;
  service: ComputersService;
  computers: Computer[];
  cursor?: string;
  offers?: PersonalComputerOffer[];
  executionProfiles?: string[];
  workspacePoolIds?: string[];
  defaultComputerId?: string;
  loading: boolean;
  error: string;
}

interface RequestView {
  scope: string;
  requests: readonly ComputerLifecycleRequest[];
  error: string;
}

export function useComputers() {
  const { computersService } = useServices();
  const { currentUser, authResolved, isLoggedIn } = useAuth();
  const ownerId = authResolved && isLoggedIn ? currentUser?.id : undefined;
  let backend: string | undefined;
  try { backend = computerLifecycleNamespace(config.apiBaseUrl + config.apiBasePath, document.baseURI); } catch { /* Actions require a safe request namespace. */ }
  const scope = ownerId && backend ? JSON.stringify([ownerId, backend]) : '';
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const request = useRef(0), sending = useRef(new Set<string>());
  const [view, setView] = useState<ComputerView>({ scope, service: computersService, computers: [], loading: false, error: '' });
  const [saved, setSaved] = useState<RequestView>({ scope, requests: [], error: '' });
  const visible: ComputerView = view.scope === scope && view.service === computersService ? view
    : { scope, service: computersService, computers: [], loading: Boolean(scope), error: '' };
  const pending: RequestView = saved.scope === scope ? saved : { scope, requests: [], error: '' };

  const loadSaved = useCallback(() => {
    if (currentScope.current !== scope) return;
    if (!ownerId || !backend) {
      setSaved({ scope, requests: [], error: '' });
      return;
    }
    try {
      const requests = readComputerLifecycleRequests(window.localStorage, ownerId, backend);
      setSaved({ scope, requests, error: '' });
    } catch {
      setSaved({ scope, requests: [], error: 'Saved Computer requests could not be read. Actions are paused; retain their original IDs.' });
    }
  }, [ownerId, backend, scope]);
  const refresh = useCallback(async (after?: string) => {
    if (!ownerId || currentScope.current !== scope) return;
    const revision = ++request.current;
    setView(previous => ({
      ...(previous.scope === scope && previous.service === computersService ? previous
        : { scope, service: computersService, computers: [] }), loading: true, error: ''
    }));
    try {
      const page = await computersService.list({ cursor: after, limit: 50 });
      if (!page.computers.every(computer => computer.userId === ownerId)) throw new Error('Computer owner observation differs.');
      if (revision !== request.current || currentScope.current !== scope) return;
      setView(previous => ({
        scope, service: computersService, computers: after && previous.scope === scope && previous.service === computersService
          ? [...new Map([...previous.computers, ...page.computers].map(computer => [computer.id, computer])).values()] : page.computers,
        cursor: page.nextCursor, offers: page.personalProfiles ?? (page.personalProfile ? [{ ...page.personalProfile, name: 'My Computer', primary: true }] : []),
        executionProfiles: page.executionProfiles ?? page.workspacePools?.map(pool => pool.id),
        workspacePoolIds: page.workspacePools?.map(pool => pool.id),
        defaultComputerId: page.defaultComputerId, loading: false, error: ''
      }));
    } catch {
      if (revision === request.current && currentScope.current === scope) setView(previous => ({
        ...previous,
        loading: false, error: 'Computers could not be loaded. Refresh to reconnect; displayed state may be older.'
      }));
    }
  }, [computersService, ownerId, scope]);
  useEffect(() => {
    loadSaved();
    void refresh();
    const changed = () => loadSaved();
    window.addEventListener('storage', changed);
    return () => {
      request.current++;
      window.removeEventListener('storage', changed);
    };
  }, [loadSaved, refresh]);

  const preparing = visible.computers.filter(computer => computer.hosted && ['starting', 'stopping'].includes(computer.status));
  const hasPreparing = preparing.length > 0;
  const nextPreparingId = useEffectEvent((lastId?: string) => {
    if (!preparing.length) return;
    const last = preparing.findIndex(computer => computer.id === lastId);
    return preparing[(last + 1) % preparing.length].id;
  });
  useEffect(() => {
    if (!hasPreparing || !ownerId) return;
    let active = true;
    let lastId: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!document.hidden) {
        const preparingId = nextPreparingId(lastId);
        if (!preparingId) return;
        lastId = preparingId;
        const revision = request.current;
        try {
          const computer = await computersService.inspect(preparingId);
          if (active && revision === request.current && currentScope.current === scope && computer.id === preparingId && computer.userId === ownerId) {
            setView(previous => ({ ...previous, computers: previous.computers.map(row => row.id === preparingId ? computer : row) }));
          }
        } catch { /* Keep the last confirmed state while disconnected. */ }
      }
      if (active) timer = setTimeout(check, 5_000);
    };
    timer = setTimeout(check, 5_000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [hasPreparing, scope, ownerId, computersService]);

  const operate = async (id: string, action: ComputerLifecycleAction, original?: ComputerLifecycleRequest) => {
    if (!ownerId || !backend || !scope || currentScope.current !== scope) throw new Error('Sign in before requesting a Computer action.');
    let selected: ComputerLifecycleRequest;
    try {
      const stored = readComputerLifecycleRequests(window.localStorage, ownerId, backend);
      if (original) {
        if (original.ownerId !== ownerId || original.backend !== backend || original.computerId !== id || original.action !== action
          || !stored.some(item => item.operationId === original.operationId && JSON.stringify(item) === JSON.stringify(original))) {
          throw new Error('Original request does not belong to this owner and backend.');
        }
        selected = original;
      } else {
        if (stored.some(item => item.computerId === id)) throw new Error('An earlier request needs review. Use its original operation ID.');
        if (!visible.computers.some(computer => computer.id === id && computer.userId === ownerId)) throw new Error('Owned Computer is not current. Refresh before acting.');
        selected = { version: 1, ownerId, backend, computerId: id, action, operationId: crypto.randomUUID() };
      }
      if (sending.current.has(selected.operationId)) throw new Error('This original request is still in progress.');
      beginComputerLifecycleRequest(window.localStorage, selected);
    } catch {
      loadSaved();
      throw new Error('The original request could not be retained or another request needs review. No new action was sent.');
    }
    sending.current.add(selected.operationId);
    loadSaved();
    try {
      const result = await computersService.operate(id, action, selected.operationId);
      if (action === 'delete' ? result !== null : result?.id !== id || result.userId !== ownerId) {
        throw new Error('The server response did not confirm this original Computer request. Keep its operation ID.');
      }
      try { completeComputerLifecycleRequest(window.localStorage, selected); }
      catch { throw new Error('The server confirmed the action, but its original request record remains. Keep the ID and refresh.'); }
      if (currentScope.current === scope) await refresh();
    } finally {
      sending.current.delete(selected.operationId);
      loadSaved();
    }
  };
  return {
    computers: visible.computers,
    cursor: visible.cursor,
    offers: visible.offers ?? [],
    defaultComputerId: visible.defaultComputerId,
    executionProfiles: visible.executionProfiles ?? [],
    workspacePoolIds: visible.workspacePoolIds ?? [],
    loading: visible.loading,
    error: visible.error,
    refresh,
    operate,
    service: computersService,
    requests: pending.requests,
    requestsError: pending.error,
    canOperate: Boolean(scope) && !pending.error,
    scope,
  };
}
