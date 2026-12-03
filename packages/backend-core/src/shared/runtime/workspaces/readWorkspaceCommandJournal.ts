import { setTimeout as delay } from 'node:timers/promises';
import type { RoutedWorkspaceExpectation, WorkspaceRunnerInvocationRouter } from '../../application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceCommandResponse } from '../../utils/workspaceCommandResult.js';
import { waitForRoutedSocket } from '../waitForRoutedSocket.js';
import { workspaceCommandHash } from '../../utils/workspaceCommandIdentity.js';
import { SocketAuthorizationError } from '../../types/SocketAuthorizationError.js';
import { waitForSharedPromise } from '../waitForSharedPromise.js';

export interface WorkspaceCommandJournalState {
  status: string;
  supportsGuiReceiptWait?: boolean;
  wheelJournalVerifier?: unknown;
  requestHash?: string;
  response?: WorkspaceCommandResponse;
}

export async function lookupWorkspaceCommandJournalOnce(router: WorkspaceRunnerInvocationRouter, targetId: string, commandId: string,
  requestHash: string, timeoutMs: number, callerSignal?: AbortSignal, workspaceExpectation?: RoutedWorkspaceExpectation,
  waitForGuiReceipt = false): Promise<WorkspaceCommandJournalState> {
  const lookup = new AbortController();
  const timer = setTimeout(() => lookup.abort(new Error('Workspace journal lookup unavailable')), timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, lookup.signal]) : lookup.signal;
  try {
    return await waitForSharedPromise(router.invoke<WorkspaceCommandJournalState>({
      targetId, action: 'command_status', payload: { commandId, requestHash, ...(waitForGuiReceipt && { waitForGuiReceipt: true }) }, timeoutMs, abortSignal: signal,
      ...(workspaceExpectation ? { workspaceExpectation } : {}),
    }), signal);
  } finally {
    clearTimeout(timer);
    lookup.abort();
  }
}

export async function recoverWorkspaceCommandResponse(
  router: WorkspaceRunnerInvocationRouter, targetId: string, commandId: string,
  action: string, payload: unknown, signal?: AbortSignal, workspaceExpectation?: RoutedWorkspaceExpectation,
): Promise<WorkspaceCommandResponse | undefined> {
  const requestHash = workspaceCommandHash(action, payload);
  const state = await readWorkspaceCommandJournal(router, targetId, commandId, requestHash, signal, workspaceExpectation);
  const response = state?.response;
  if (state?.status !== 'completed' || state.requestHash !== requestHash
    || response?.id !== commandId || response.action !== action || typeof response.success !== 'boolean') return undefined;
  return response;
}

/** Reconnect and observe the journal only; never dispatch the original action. */
export async function readWorkspaceCommandJournal(
  router: WorkspaceRunnerInvocationRouter, targetId: string, commandId: string,
  requestHash: string, signal?: AbortSignal,
  workspaceExpectation?: RoutedWorkspaceExpectation,
  waitForGuiReceipt = false,
): Promise<WorkspaceCommandJournalState | undefined> {
  workspaceExpectation = workspaceExpectation ? { ...workspaceExpectation } : undefined;
  const deadline = Date.now() + 15_000;
  let state: WorkspaceCommandJournalState | undefined;
  let backoff = 100;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      await waitForRoutedSocket(router, targetId, Math.max(1, Math.min(5_000, deadline - Date.now())), signal);
      const timeoutMs = Math.max(1, Math.min(5_000, deadline - Date.now()));
      state = await lookupWorkspaceCommandJournalOnce(router, targetId, commandId, requestHash, timeoutMs, signal, workspaceExpectation, waitForGuiReceipt);
      if (shouldStopJournalPolling(state, requestHash)) break;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof SocketAuthorizationError && error.reason === 'rejected') break;
    }
    if (Date.now() >= deadline) break;
    await delay(Math.min(backoff, deadline - Date.now()), undefined, { signal });
    backoff = Math.min(1_000, backoff * 2);
  }
  return state;
}

function shouldStopJournalPolling(state: WorkspaceCommandJournalState | undefined, requestHash: string): boolean {
  return Boolean(state && (state.status !== 'running' || state.requestHash !== requestHash));
}
