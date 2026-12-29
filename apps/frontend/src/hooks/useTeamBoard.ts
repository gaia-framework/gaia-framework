import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '@gaia-framework/browser-sdk';
import type { BoardCommand, BoardHistory } from '../services/AgentTeamsService';
import { SUBAGENT_ACTIVITY_EVENT } from '../services/SubagentsService';
import { createSubagentRefreshScheduler } from '../utils/subagentRefresh';
import { isAuthenticationRequired } from '../utils/authenticationRequired';
import { useServices } from './useServices';

const message = (issue: unknown) => issue instanceof Error ? issue.message : 'Unable to refresh the plan.';

export function useTeamBoard(root: string, revision: number | undefined, paused: boolean) {
  const { subagentsService } = useServices();
  const service = subagentsService.teams;
  const previous = useRef<BoardHistory | undefined>(undefined);
  const [history, setHistory] = useState<BoardHistory>();
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [error, setError] = useState('');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [permissionLost, setPermissionLost] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [awaitingRefresh, setAwaitingRefresh] = useState(false);
  const [generation, setGeneration] = useState(0);
  const retry = useCallback(() => {
    setAwaitingRefresh(true);
    setPermissionLost(false);
    setSessionExpired(false);
    setGeneration(value => value + 1);
  }, []);

  useEffect(() => {
    const online = () => setOffline(false);
    const disconnected = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', disconnected);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', disconnected);
    };
  }, []);

  const shouldFetch = !!revision || !!generation || !!history;
  useEffect(() => {
    if (paused || offline || sessionExpired || permissionLost || !shouldFetch) return;
    const controller = new AbortController();
    const { signal } = controller;
    let inFlight = false;
    const refresh = async () => {
      if (signal.aborted || inFlight) return;
      inFlight = true;
      setLoading(true);
      try {
        const result = await service.history(root, signal, previous.current);
        if (signal.aborted) return;
        previous.current = result;
        setHistory(result);
        setError('');
      } catch (error_) {
        if (signal.aborted) return;
        if (isAuthenticationRequired(error_)) setSessionExpired(true);
        else if (error_ instanceof ApiClientError && (error_.status === 403 || error_.status === 404)) {
          setPermissionLost(true);
          setHistory(undefined);
          previous.current = undefined;
        } else setError(message(error_));
      } finally {
        inFlight = false;
        if (!signal.aborted) {
          setLoading(false);
          setAwaitingRefresh(false);
        }
      }
    };
    const scheduler = createSubagentRefreshScheduler(() => void refresh(), 2500);
    const update = () => scheduler.immediate();
    update();
    const poll = window.setInterval(() => {
      const status = previous.current?.board.status;
      if (!status || ['active', 'sealed'].includes(status)) scheduler.schedule();
    }, 5000);
    window.addEventListener('focus', update);
    window.addEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    return () => {
      controller.abort();
      scheduler.dispose();
      window.clearInterval(poll);
      window.removeEventListener('focus', update);
      window.removeEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    };
  }, [root, service, paused, generation, revision, shouldFetch, offline, sessionExpired, permissionLost]);

  const pending = service.pending(root);
  const unavailable = offline || paused || sessionExpired || permissionLost;
  const execute = async (command?: BoardCommand) => {
    if (busy || unavailable) return false;
    setBusy(true);
    setNotice('');
    try {
      if (command) await service.submit(root, command);
      else await service.recover(root);
      window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
      retry();
      return true;
    } catch (error_) {
      if (error_ instanceof ApiClientError && error_.status === 409) {
        setNotice(error_.message + ' Review the refreshed plan before retrying.');
        retry();
      } else if (isAuthenticationRequired(error_)) setSessionExpired(true);
      else setNotice(message(error_));
      return false;
    } finally { setBusy(false); }
  };
  return {
    history, offline, loading, error, sessionExpired, permissionLost, retry, busy, notice, pending,
    disabled: busy || awaitingRefresh || unavailable || !!pending || !!error || (!!revision && !history),
    submit: (command: BoardCommand) => execute(command),
    recover: () => execute(),
  };
}
