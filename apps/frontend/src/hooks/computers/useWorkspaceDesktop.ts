import { useCallback, useEffect, useRef, useState } from 'react';
import { DesktopInputChannel, skippedWheelSuccessor, type DesktopKeyInput } from './input/DesktopInputChannel';
import { canOpenDesktopVideo } from './video/desktopVideoSupport';
import {
  ApiClientError, WorkspaceGuiClient, type WorkspaceGuiCommand, type WorkspaceGuiInput, type WorkspaceGuiResultRequest,
  type WorkspaceGuiState, type WorkspaceGuiView, type WorkspaceGuiWorkspace
} from '@gaia-framework/browser-sdk';

export type WorkspaceDesktopClient = Pick<WorkspaceGuiClient, 'workspace' | 'inspect' | 'control' | 'input' | 'result' | 'screenshot'> & Partial<Pick<WorkspaceGuiClient, 'video' | 'openVideo' | 'performance' | 'dragSample'>>;
interface DesktopState {
  workspace?: WorkspaceGuiWorkspace; view?: WorkspaceGuiView; authority?: WorkspaceGuiState; image?: string;
  loading: boolean; busy: boolean; verified: boolean; needsRecovery: boolean; notice: string; error: string; unavailable: string;
}
interface Attempt { autoRecover: boolean; view: WorkspaceGuiView; admissionRevision?: number; epoch: number; operationId: string; input: WorkspaceGuiInput }
interface WheelSuccessor {
  wheel: Attempt;
  key: Attempt;
  receipt: Promise<WorkspaceGuiCommand | typeof skippedWheelSuccessor | undefined>;
}
const WATCH_WINDOW_MS = 60_000;
const FRAME_INTERVAL_MS = 2_000;
const initial: DesktopState = { loading: true, busy: false, verified: false, needsRecovery: false, notice: '', error: '', unavailable: '' };

/** Server authority owns control and pending input. The browser retains only its current request for receipt-only recovery. */
export function useWorkspaceDesktop(workspaceId: string, client: WorkspaceDesktopClient, expectedParentRunId?: string, previewOnOpen = false, expectedGeneration?: number, videoUnsupported = false) {
  const canOpenVideo = canOpenDesktopVideo(client);
  const continuous = !videoUnsupported && canOpenVideo;
  const [viewId] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<DesktopState>(initial);
  const channel = useRef<DesktopInputChannel | undefined>(undefined);
  const pinnedView = useRef<WorkspaceGuiView | undefined>(undefined);
  const current = useRef(initial), scope = useRef(0);
  const successor = useRef<WheelSuccessor | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined), attempt = useRef<Attempt | undefined>(undefined);
  const hoverComplete = useRef<Promise<void> | undefined>(undefined);
  const waitingForHover = useRef(false);
  const activeInputs = useRef(new Set<Promise<void>>());
  const handbackScope = useRef<number | undefined>(undefined);
  const watchRequest = useRef<AbortController | undefined>(undefined);
  const [watchUntil, setWatchUntil] = useState<number | undefined>(undefined);
  const update = useCallback((patch: Partial<DesktopState>) => {
    current.current = { ...current.current, ...patch };
    setState(current.current);
  }, []);

  const read = useCallback(async (signal: AbortSignal, image: boolean): Promise<Partial<DesktopState>> => {
    const workspace = await client.workspace(workspaceId, { signal });
    signal.throwIfAborted();
    if (workspace.id !== workspaceId || workspace.status !== 'running' || !workspace.durable || workspace.gui !== true
      || !Number.isSafeInteger(workspace.generation) || workspace.generation! < 1 || !workspace.parentRunId
      || (expectedGeneration !== undefined && workspace.generation !== expectedGeneration)
      || (pinnedView.current && (workspace.generation !== pinnedView.current.generation || workspace.parentRunId !== pinnedView.current.parentRunId))
      || (expectedParentRunId !== undefined && workspace.parentRunId !== expectedParentRunId)) {
      return {
        workspace, view: undefined, authority: undefined, image: undefined, verified: false,
        unavailable: 'This workspace does not currently provide an active desktop.'
      };
    }
    const view: WorkspaceGuiView = { viewId, generation: workspace.generation!, parentRunId: workspace.parentRunId };
    const authority = await client.inspect(workspaceId, view, { signal });
    signal.throwIfAborted();
    assertDesktopAuthority(authority, workspaceId, view);
    pinnedView.current = view;
    const observed = { workspace, view, authority, verified: true, unavailable: '' };
    if (!image) return observed;
    try {
      const screenshot = await client.screenshot(workspaceId, { ...view, operationId: crypto.randomUUID() }, { signal });
      return { ...observed, image: screenshot.image };
    } catch (error) {
      if (!(error instanceof ApiClientError && error.status === 409 && error.code === 'workspace_gui_input_unresolved')) throw error;
      signal.throwIfAborted();
      // A preview has its own operation ID. Only a fresh control read can identify pending human input.
      const latest = await client.inspect(workspaceId, view, { signal });
      signal.throwIfAborted();
      assertDesktopAuthority(latest, workspaceId, view);
      return { ...observed, authority: latest, image: undefined, notice: 'Preview unavailable. Control refreshed.' };
    }
  }, [client, workspaceId, viewId, expectedParentRunId, expectedGeneration]);

  useEffect(() => {
    const generation = ++scope.current, abort = new AbortController();
    request.current?.abort();
    request.current = abort;
    attempt.current = undefined;
    successor.current = undefined;
    pinnedView.current = undefined;
    activeInputs.current.clear();
    setWatchUntil(undefined);
    update({ ...initial, workspace: undefined, view: undefined, authority: undefined, image: undefined });
    void read(abort.signal, previewOnOpen && !canOpenVideo && !document.hidden).then(result => {
      if (scope.current !== generation || abort.signal.aborted) return;
      update(result);
      if (previewOnOpen && !canOpenVideo && result.verified && !result.authority?.control?.pendingInput) {
        setWatchUntil(performance.now() + WATCH_WINDOW_MS);
      }
    }).catch(() => {
      if (scope.current === generation && !abort.signal.aborted) update({ error: 'Desktop access could not be verified. Refresh to reconnect.' });
    }).finally(() => {
      if (scope.current === generation && request.current === abort) {
        request.current = undefined;
        update({ loading: false });
      }
    });
    return () => {
      scope.current = generation + 1;
      abort.abort();
      request.current?.abort();
    };
  }, [read, update, previewOnOpen, canOpenVideo]);

  useEffect(() => {
    // Discovering an unsupported decoder must not reset an active control claim or its pending input receipt.
    if (videoUnsupported && previewOnOpen && state.verified && !document.hidden)
      setWatchUntil(performance.now() + WATCH_WINDOW_MS);
  }, [videoUnsupported, previewOnOpen, state.verified]);

  const restoreInputView = useCallback(async (error: unknown, signal: AbortSignal, generation: number, quiet: boolean) => {
    try {
      const fresh = await read(signal, false);
      if (scope.current !== generation || signal.aborted) return true;
      if (!fresh.verified) return false;
      const held = !!attempt.current || !!fresh.authority?.control?.pendingInput;
      update({ ...fresh, needsRecovery: held, notice: '', error: held && !quiet ? desktopError(error, true, false) : '' });
      return true;
    } catch {
      return false;
    }
  }, [read, update]);

  const handleOperationFailure = useCallback(async (error: unknown, signal: AbortSignal, generation: number,
    watch: boolean, quiet: boolean) => {
    if (scope.current !== generation) return;
    // Cancelling an observation discards its late frame, without changing any input/recovery state.
    if (watch && signal.aborted) return;
    setWatchUntil(undefined);
    const invalidAccess = error instanceof ApiClientError
      && ([401, 403, 404].includes(error.status ?? 0) || error.code === 'workspace_gui_binding_stale');
    const unresolved = !!attempt.current || !!current.current.authority?.control?.pendingInput;
    // Losing an input acknowledgement does not revoke a separately authorized video view.
    // Check the binding again before keeping the stream; input stays fenced by its original operation.
    const unresolvedReceipt = error instanceof ApiClientError && ['workspace_gui_input_unresolved',
      'workspace_gui_receipt_unavailable'].includes(error.code ?? '');
    if ((quiet || unresolvedReceipt) && unresolved && !invalidAccess && !signal.aborted) {
      if (await restoreInputView(error, signal, generation, quiet)) return;
      if (scope.current !== generation) return;
    }
    update({
      verified: false, image: undefined, ...(invalidAccess ? { view: undefined, authority: undefined } : {}),
      notice: '', needsRecovery: unresolved, error: desktopError(error, unresolved, signal.aborted)
    });
  }, [restoreInputView, update]);

  const beginOperation = useCallback((generation: number, deadline: number | undefined, hover: boolean, quiet: boolean) => {
    // An owner action takes priority over an in-flight, read-only frame.
    if (deadline === undefined && watchRequest.current) {
      watchRequest.current.abort();
      if (request.current === watchRequest.current) request.current = undefined;
    }
    if (request.current) return;
    const abort = new AbortController();
    let finishHover: (() => void) | undefined;
    if (hover) hoverComplete.current = new Promise(resolve => { finishHover = resolve; });
    const timer = deadline === undefined ? undefined : setTimeout(() => abort.abort(new Error('Desktop watching expired')),
      Math.max(0, Math.min(10_000, deadline - performance.now())));
    if (deadline !== undefined) watchRequest.current = abort;
    request.current = abort;
    if (deadline === undefined && !hover && !quiet) update({ busy: true, error: '', notice: '' });
    const finishOperation = () => {
      if (finishHover) {
        hoverComplete.current = undefined;
        finishHover();
      }
      if (timer !== undefined) clearTimeout(timer);
      if (watchRequest.current === abort) watchRequest.current = undefined;
      if (scope.current === generation && request.current === abort) {
        request.current = undefined;
        if (deadline === undefined && !hover) update({ busy: false });
      }
    };
    return { abort, finishOperation };
  }, [update]);

  const perform = useCallback(async (operation: (snapshot: DesktopState, signal: AbortSignal) => Promise<Partial<DesktopState>>, deadline?: number, hover = false, quiet = false) => {
    const generation = scope.current;
    // Preserve a deliberate click or handback behind an already admitted move.
    if (hoverComplete.current) {
      if (hover || deadline !== undefined || waitingForHover.current) return;
      waitingForHover.current = true;
      if (!quiet) update({ busy: true });
      try { await hoverComplete.current; } finally { waitingForHover.current = false; }
      if (scope.current !== generation) return;
      if (!current.current.verified || current.current.needsRecovery || current.current.authority?.control?.pendingInput) {
        update({ busy: false });
        return;
      }
    }
    const admitted = beginOperation(generation, deadline, hover, quiet);
    if (!admitted) return;
    const { abort, finishOperation } = admitted;
    try {
      const result = await operation(current.current, abort.signal);
      if (scope.current !== generation) return;
      abort.signal.throwIfAborted();
      update({ ...result, needsRecovery: !!attempt.current });
    } catch (error) {
      await handleOperationFailure(error, abort.signal, generation, deadline !== undefined, hover || quiet);
    } finally {
      finishOperation();
    }
  }, [beginOperation, handleOperationFailure, update]);

  const refresh = (requestScreenshot = false) => perform((_snapshot, signal) => read(signal, requestScreenshot || !continuous));
  useEffect(() => {
    if (watchUntil === undefined) return;
    let closed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      closed = true;
      setWatchUntil(undefined);
      watchRequest.current?.abort();
    };
    const expires = setTimeout(stop, Math.max(0, watchUntil - performance.now()));
    const frame = async () => {
      if (closed) return;
      if (performance.now() >= watchUntil || !current.current.verified || current.current.needsRecovery
        || current.current.authority?.control?.pendingInput) {
        stop();
        return;
      }
      // No background-tab polling, overlap, takeover, input or receipt replay.
      if (!document.hidden && !request.current) await perform((_snapshot, signal) => read(signal, true), watchUntil);
      if (!closed) timer = setTimeout(() => void frame(), FRAME_INTERVAL_MS);
    };
    const visibilityChanged = () => {
      if (document.hidden) watchRequest.current?.abort();
    };
    document.addEventListener('visibilitychange', visibilityChanged);
    timer = setTimeout(() => void frame(), FRAME_INTERVAL_MS);
    return () => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(expires);
      watchRequest.current?.abort();
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [watchUntil, perform, read]);
  const control = (target: 'human' | 'run') => perform(async (snapshot, signal) => {
    if (!snapshot.verified || !snapshot.view || !snapshot.authority || snapshot.authority.control?.pendingInput || attempt.current) return {};
    update({ image: undefined });
    let authority: WorkspaceGuiState;
    try {
      authority = await client.control(workspaceId, {
        ...snapshot.view,
        expectedRevision: snapshot.authority.control?.revision ?? null, target
      }, { signal });
    } catch (error) {
      if (!(error instanceof ApiClientError) || error.code !== 'workspace_gui_control_conflict') throw error;
      const latest = await read(signal, !continuous);
      return { ...latest, notice: latest.verified ? 'Desktop control changed. Review its current state and choose again.' : '' };
    }
    signal.throwIfAborted();
    assertDesktopAuthority(authority, workspaceId, snapshot.view);
    const screenshot = !continuous && target === 'human'
      ? await client.screenshot(workspaceId, { ...snapshot.view, operationId: crypto.randomUUID() }, { signal }) : undefined;
    const notice = target === 'human' ? 'You have desktop control.' : 'Desktop control returned to the Run.';
    return { authority, verified: true, image: screenshot?.image, notice: continuous ? '' : notice };
  });
  const offerAfterWheel = (input: DesktopKeyInput) => {
    const wheel = attempt.current, signal = request.current?.signal;
    if (!wheel?.autoRecover || wheel.input.action !== 'gui_scroll' || successor.current || !signal || signal.aborted ||
      !current.current.verified || handbackScope.current === scope.current || document.hidden) return false;
    const key: Attempt = {
      autoRecover: true, epoch: wheel.epoch, view: { ...wheel.view },
      operationId: crypto.randomUUID(), input: structuredClone(input)
    };
    const receipt = channel.current?.afterWheel(wheel.operationId, key.operationId, input, signal);
    if (!receipt) return false;
    // Both IDs remain recoverable even if the key reply arrives before the wheel reply or the socket closes.
    successor.current = { wheel, key, receipt: receipt.catch(() => undefined) };
    return true;
  };

  const settleWheelSuccessor = useCallback(async (wheel: Attempt, result: WorkspaceGuiCommand, signal: AbortSignal) => {
    const next = successor.current;
    if (next?.wheel !== wheel) return result;
    signal.throwIfAborted();
    successor.current = undefined;
    if (!result.success) return skippedWheelSuccessor;
    // The viewer never predicts a delivery revision. A key already on the wire is recovered by identity.
    next.key.admissionRevision = result.controlRevision;
    attempt.current = next.key;
    const reply = await next.receipt;
    signal.throwIfAborted();
    if (reply) return reply;
    return recoverOriginalInput(client, workspaceId, next.key, signal);
  }, [client, workspaceId]);

  const send = async (input: WorkspaceGuiInput, hover = false, direct = false, operationId?: string) => {
    if (handbackScope.current === scope.current) return false;
    let completed = false;
    const delivery = perform(async (snapshot, signal) => {
      const control = snapshot.authority?.control;
      if (!snapshot.verified || !snapshot.view || control?.controller.kind !== 'human' || !control.controller.currentView
        || control.pendingInput || attempt.current) return {};
      const original: Attempt = {
        autoRecover: direct || hover, view: { ...snapshot.view }, admissionRevision: control.revision, epoch: control.epoch,
        operationId: operationId ?? crypto.randomUUID(), input: structuredClone(input)
      };
      attempt.current = original;

      const body = { ...original.view, operationId: original.operationId, expectedRevision: control.revision, input: original.input };
      const first = await (channel.current?.input(body, signal) ?? client.input(workspaceId, body, { signal })).catch(async (error: unknown) => {
        // Only this structured schema refusal proves that input never reached admission.
        if (isRejectedGuiRequest(error) && attempt.current === original) {
          attempt.current = undefined;
          update({ needsRecovery: false });
        } else if ((direct || hover) && !signal.aborted && !(error instanceof ApiClientError && [400, 401, 403, 404].includes(error.status ?? 0))) {
          return recoverOriginalInput(client, workspaceId, original, signal);
        }
        throw error;
      });
      signal.throwIfAborted();
      const final = await settleWheelSuccessor(original, first, signal);
      signal.throwIfAborted();
      const skipped = final === skippedWheelSuccessor;
      const result = skipped ? first : final;
      attempt.current = undefined;
      const authority = result.controlRevision !== undefined && result.controlRevision > control.revision
        ? { ...snapshot.authority!, control: { ...control, revision: result.controlRevision } }
        : await client.inspect(workspaceId, snapshot.view, { signal });
      signal.throwIfAborted();
      assertDesktopAuthority(authority, workspaceId, snapshot.view);
      if (skipped) return { authority, verified: true, notice: 'The key following the scroll was skipped. Check the desktop before typing it again.' };
      completed = result.success;
      if ((hover || direct && continuous) && result.success) return { authority, verified: true, notice: '', error: '' };
      const screenshot = continuous ? undefined : await client.screenshot(workspaceId, { ...snapshot.view, operationId: crypto.randomUUID() }, { signal });
      return { authority, verified: true, image: screenshot?.image, notice: result.success ? 'Input completed.' : 'Input failed. Review the desktop before correcting it.' };
    }, undefined, hover, direct);
    activeInputs.current.add(delivery);
    try { await delivery; } finally { activeInputs.current.delete(delivery); }
    return completed;
  };

  const returnControl = async () => {
    const generation = scope.current;
    if (handbackScope.current === generation) return;
    handbackScope.current = generation;
    try {
      // An acknowledgement may arrive before its final authority inspection. Honor a
      // handback click in that interval while preventing queued input from overtaking it.
      if (activeInputs.current.size) await Promise.allSettled(activeInputs.current);
      if (generation === scope.current && !attempt.current && !current.current.needsRecovery) await control('run');
    } finally {
      if (handbackScope.current === generation) handbackScope.current = undefined;
    }
  };

  const recover = useCallback((source?: 'pending') => perform(async (snapshot, signal) => {
    if (!snapshot.view) return {};
    const original = attempt.current;
    const receipt = await readRecoveryReceipt(client, workspaceId, snapshot, snapshot.view, original, source, signal);
    if (!receipt) return {};
    signal.throwIfAborted();
    let { result } = receipt;
    let skipped = false;
    if (original && successor.current?.wheel === original) {
      if (result.action === 'gui_scroll') {
        const final = await settleWheelSuccessor(original, result, signal);
        if (final === skippedWheelSuccessor) skipped = true;
        else result = final;
      } else {
        // Explicit recovery of the server's stored hold (including under a replaced login)
        // is allowed to settle the successor already pending there. Never dispatch either ID again.
        if (receipt.source !== 'pending' || result.action !== successor.current.key.input.action) throw new Error('Unexpected pending action');
        successor.current = undefined;
      }
    }
    const authority = await client.inspect(workspaceId, snapshot.view, { signal });
    signal.throwIfAborted();
    assertDesktopAuthority(authority, workspaceId, snapshot.view);
    attempt.current = undefined;
    return { authority, verified: true, notice: recoveryNotice(source, result, skipped) };
  }), [client, workspaceId, perform, settleWheelSuccessor]);

  const recoveryViewId = state.view?.viewId;
  useEffect(() => {
    const original = attempt.current;
    if (!original?.autoRecover || !state.needsRecovery || !recoveryViewId) return;
    // A direct input can outlive the connection that carried it. Resume its exact receipt
    // when the tab is visible again. Never retry the gesture or claim another view's hold.
    const resume = () => {
      if (attempt.current === original && original.autoRecover && !request.current &&
        navigator.onLine && !document.hidden && current.current.view) void recover();
    };
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    const timers = [1500, 4500, 10000].map(delay => setTimeout(resume, delay));
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [state.needsRecovery, recoveryViewId, recover]);

  const owned = state.authority?.control?.controller;
  const inputEpoch = owned?.kind === 'human' && owned.currentView ? state.authority?.control?.epoch : undefined;
  const parent = state.view?.parentRunId, generation = state.view?.generation;
  useEffect(() => {
    if (!inputEpoch || !parent || !generation || !(client instanceof WorkspaceGuiClient)) return;
    const transport = new DesktopInputChannel(workspaceId, { viewId, generation, parentRunId: parent }, inputEpoch);
    channel.current = transport;
    return () => {
      channel.current = undefined;
      transport.close();
    };
  }, [client, workspaceId, viewId, generation, parent, inputEpoch]);
  return {
    ...state, canInput: state.verified && !state.loading && !state.busy && !state.needsRecovery
      && owned?.kind === 'human' && owned.currentView && !state.authority?.control?.pendingInput,
    canRecoverPending: state.verified && !!state.authority?.control?.pendingInput && !!attempt.current,
    watching: watchUntil !== undefined,
    startWatching: () => {
      if (current.current.verified && !current.current.needsRecovery
        && !current.current.authority?.control?.pendingInput) setWatchUntil(performance.now() + WATCH_WINDOW_MS);
    },
    stopWatching: () => {
      setWatchUntil(undefined);
      watchRequest.current?.abort();
    },
    refresh, takeControl: () => control('human'), returnControl, send: async (input: WorkspaceGuiInput) => { await send(input); },
    sendDirect: (input: WorkspaceGuiInput, operationId?: string) => send(input, false, true, operationId), offerAfterWheel,
    updateDrag: async (operationId: string, sample: { x: number; y: number; sequence: number; release: boolean; buttonEdges?: Array<{ x: number; y: number }> }) => {
      const active = attempt.current;
      if (active?.operationId !== operationId || active.input.action !== 'gui_drag' || !active.input.payload.interactive
        || !client.dragSample || !current.current.verified) return false;
      const signal = AbortSignal.timeout(1600);
      const result = await (channel.current?.drag({ operationId, ...sample }, signal) ??
        client.dragSample(workspaceId, { ...active.view, operationId, epoch: active.epoch, ...sample }, { signal }));
      return result.accepted;
    }, movePointer: (point: { x: number; y: number }) => send({ action: 'gui_move', payload: point }, true), recover: () => recover(),
    recoverPending: () => recover('pending'),
    stopWaiting: () => {
      if (attempt.current) attempt.current.autoRecover = false;
      request.current?.abort(new Error('Stopped waiting'));
    }
  };
}

export function assertDesktopAuthority(authority: WorkspaceGuiState, workspaceId: string, view: WorkspaceGuiView): void {
  if (authority.workspaceId !== workspaceId || authority.parentRunId !== view.parentRunId || authority.generation !== view.generation) {
    throw new Error('Desktop authority belongs to another workspace or Run');
  }
}

async function originalResultRequest(client: WorkspaceDesktopClient, workspaceId: string, original: Attempt,
  signal: AbortSignal, fenceMissing: boolean): Promise<WorkspaceGuiResultRequest> {
  if (fenceMissing && original.admissionRevision === undefined) {
    // Both socket replies may have been lost. Read current authority before asking the server to
    // fence an undelivered key. A different view, epoch or held operation cannot authorize that CAS.
    const authority = await client.inspect(workspaceId, original.view, { signal });
    signal.throwIfAborted();
    assertDesktopAuthority(authority, workspaceId, original.view);
    const control = authority.control;
    if (control?.epoch === original.epoch && control.controller.kind === 'human' && control.controller.currentView && !control.pendingInput) {
      original.admissionRevision = control.revision;
    }
  }
  return {
    ...original.view, source: 'operation', epoch: original.epoch, operationId: original.operationId, input: original.input,
    ...(fenceMissing && { admissionRevision: original.admissionRevision, cancelIfUndelivered: true })
  };
}

function recoveryNotice(source: 'pending' | undefined, result: WorkspaceGuiCommand, skipped: boolean): string {
  if (skipped) return 'The key following the scroll was skipped. Check the desktop before typing it again.';
  const subject = source === 'pending' ? 'Workspace pending input' : 'Original input';
  return `${subject} ${result.success ? 'completed' : 'failed'}. No input was resent.`;
}

async function readRecoveryReceipt(client: WorkspaceDesktopClient, workspaceId: string, snapshot: DesktopState,
  view: WorkspaceGuiView, original: Attempt | undefined, source: 'pending' | undefined, signal: AbortSignal) {
  const control = snapshot.authority?.control;
  const pending = control?.pendingInput;
  // A replaced session derives a different operation identity. Only this explicit action
  // may select the server's stored pending receipt instead of the retained local request.
  if (source === 'pending' && (!snapshot.verified || !pending)) return undefined;
  let body: WorkspaceGuiResultRequest;
  if (original && source !== 'pending') body = await originalResultRequest(client, workspaceId, original, signal, true);
  else if (pending) body = { ...view, source: 'pending', expectedRevision: control.revision };
  else return undefined;
  const result = await client.result(workspaceId, { ...body, cancelIfUndelivered: true }, { signal });
  signal.throwIfAborted();
  if (body.source === 'pending' && (result.commandId !== pending!.commandId || result.action !== pending!.action)) {
    throw new Error('Pending receipt identity did not match');
  }
  if (original && body.source === 'operation' && result.action !== original.input.action) throw new Error('Original receipt action did not match');

  return { result, source: body.source };
}

async function recoverOriginalInput(client: WorkspaceDesktopClient, workspaceId: string, original: Attempt, signal: AbortSignal) {
  for (const delay of [0, 200, 650, 1500, 3000]) {
    if (delay) await waitForReceipt(delay, signal);
    try {
      const body = await originalResultRequest(client, workspaceId, original, signal, delay >= 650);
      const result = await client.result(workspaceId, body, { signal });
      if (result.action !== original.input.action) throw new Error('Original receipt action did not match');
      return result;
    } catch (error) {
      if (delay === 3000 || !(error instanceof ApiClientError) ||
        !['workspace_gui_input_unresolved', 'workspace_gui_receipt_unavailable', 'workspace_gui_unavailable'].includes(error.code ?? '')) throw error;
    }
  }
  throw new Error('Desktop input requires its original receipt');
}

function waitForReceipt(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

function isRejectedGuiRequest(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 400 && error.code === 'workspace_gui_request_invalid';
}

function desktopError(error: unknown, unresolved: boolean, aborted: boolean): string {
  if (aborted) return unresolved ? 'Stopped waiting. Recover the original result before sending another input.' : 'Stopped waiting. Refresh to check current control.';
  if (error instanceof ApiClientError) {
    if ([401, 403].includes(error.status ?? 0)) return 'Your current human session could not be verified. Sign in again and refresh.';
    if (unresolved && error.code === 'workspace_gui_input_unresolved') return 'The original input is still unresolved. Choose Recover original result to check its status.';
    if (error.code === 'workspace_gui_control_conflict') return 'Desktop control changed. Refresh before taking control or sending input.';
    if (error.code === 'workspace_gui_binding_stale') return 'The workspace changed. Refresh to verify its current desktop.';
  }
  return unresolved ? 'The last input is unconfirmed. Choose Recover original result to check what reached your Computer.'
    : 'Desktop access was not confirmed. Refresh to reconnect.';
}
