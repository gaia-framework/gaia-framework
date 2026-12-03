import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { RunLifecycleLookup } from '../../../../shared/application/services/runs/RunLifecycleLookup.js';
import type { WorkspaceRunnerInvocationRouter } from '../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { lookupWorkspaceCommandJournalOnce, readWorkspaceCommandJournal, type WorkspaceCommandJournalState } from '../../../../shared/runtime/workspaces/readWorkspaceCommandJournal.js';
import type { WorkspaceCommandResponse } from '../../../../shared/utils/workspaceCommandResult.js';
import type { WorkspaceGuiBinding } from '../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiCommandIdentity, WorkspaceGuiTerminalReceipt, WorkspaceGuiTerminalReceiptReader, WorkspaceGuiWheelReceiptConsumer } from '../../application/services/gui/WorkspaceGuiTerminalReceiptReader.js';
import { requireWorkspaceGuiRunAuthority } from '../../application/services/gui/WorkspaceGuiRunAuthority.js';

import { verifiedWheelResponse, wheelJournalVerifier, type WheelJournalVerifier } from '../../../../shared/runtime/workspaces/workspaceWheelJournalProof.js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

const wheelReceiptChannel = channel('gaia.workspace.wheel-receipt');
type WheelReceiptStage = 'read-started' | 'wait-started' | 'wait-expired' | 'original-arrived' | 'original-failed' |
  'signature-valid' | 'signature-unavailable' | 'connection-current' | 'connection-stale' | 'journal-started' |
  'journal-terminal' | 'journal-inconclusive' | 'original-selected' | 'journal-selected' | 'consumed';

/** In-process diagnostics only. Readers can correlate stages without seeing identities, input or journal contents. */
function wheelReceiptTrace(binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity) {
  if (input.action !== 'gui_scroll' || !wheelReceiptChannel.hasSubscribers) return undefined;
  const tag = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24);
  const workspaceTag = tag(binding.workspaceId), commandTag = tag(input.commandId), start = performance.now();
  return (stage: WheelReceiptStage) => wheelReceiptChannel.publish({
    workspaceTag, commandTag, stage,
    elapsedMs: Math.round((performance.now() - start) * 100) / 100
  });
}

/** Reads only the original protected supervisor journal over source- and generation-bound runner WSS. */
export class RoutedWorkspaceGuiTerminalReceiptReader implements WorkspaceGuiTerminalReceiptReader {
  private readonly waitingSupervisors = new Map<string, WheelJournalVerifier | undefined>();

  constructor(private readonly workspaces: Pick<WorkspaceRunAppService, 'requireActiveRun'>,
    private readonly runs: RunLifecycleLookup, private readonly router: WorkspaceRunnerInvocationRouter) { }

  supportsGuiReceiptWait(binding: WorkspaceGuiBinding): boolean { return this.waitingSupervisors.has(bindingKey(binding)); }

  async findOriginalTerminalReceipt(binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity,
    signal?: AbortSignal, mode?: 'once'): Promise<WorkspaceGuiTerminalReceipt | null> {
    return this.readOriginal(binding, input, signal, mode, receipt => receipt);
  }

  withOriginalWheelReceipt<T>(binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity, signal: AbortSignal | undefined,
    mode: 'once' | undefined, consumer: WorkspaceGuiWheelReceiptConsumer<T>, delivery?: Promise<unknown>): Promise<T | null> {
    if (input.action !== 'gui_scroll') throw new Error('Expected an original wheel receipt');
    return this.readOriginal(binding, input, signal, mode, receipt => consumer.consume(receipt), () => consumer.requireHumanSession(), delivery);
  }

  private async readOriginal<T>(binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity, signal: AbortSignal | undefined,
    mode: 'once' | undefined, consume: (receipt: WorkspaceGuiTerminalReceipt) => T | Promise<T>,
    requireHumanSession?: () => Promise<void>, delivery?: Promise<unknown>): Promise<T | null> {
    binding = { ...binding };
    input = { ...input };
    const trace = wheelReceiptTrace(binding, input);
    trace?.('read-started');
    const authorizeRead = async () => {
      signal?.throwIfAborted();
      if (requireHumanSession) await requireHumanSession();
      await requireWorkspaceGuiRunAuthority(this.workspaces, this.runs, binding);
      signal?.throwIfAborted();
    };
    const authorizeResult = async () => {
      await requireWorkspaceGuiRunAuthority(this.workspaces, this.runs, binding);
      if (requireHumanSession) await requireHumanSession();
      signal?.throwIfAborted();
    };
    await authorizeRead();
    const key = bindingKey(binding);
    const verifier = this.waitingSupervisors.get(key);
    let lateOriginal: ((scope: AbortSignal) => Promise<WorkspaceCommandResponse | undefined>) | undefined;
    const consumeOriginal = async (response: WorkspaceCommandResponse) => {
      await authorizeResult();
      trace?.('original-selected');
      const result = await consume({ binding, commandId: input.commandId, requestHash: input.requestHash, status: 'completed', response });
      trace?.('consumed');
      return result;
    };
    if (mode === 'once' && delivery && verifier && this.router.hasCurrentPrivateGuiConnection) {
      const result = await observeWheelDelivery(delivery, binding, input, verifier,
        this.router.hasCurrentPrivateGuiConnection.bind(this.router), trace, signal);
      if (result.response) return consumeOriginal(result.response);
      lateOriginal = result.lateOriginal;
      // Missing replies, signature errors and socket replacement use the original protected read, never another input.
      await authorizeRead();
    }
    const wheel = input.action === 'gui_scroll';
    const waited = wheel && this.supportsGuiReceiptWait(binding);
    const lookup = (wait: boolean, lookupSignal = signal) => mode === 'once'
      ? lookupWorkspaceCommandJournalOnce(this.router, binding.workspaceId, input.commandId, input.requestHash, 2500, lookupSignal, binding, wait)
        .catch(() => {
          lookupSignal?.throwIfAborted();
          return undefined;
        })
      : readWorkspaceCommandJournal(this.router, binding.workspaceId, input.commandId, input.requestHash, lookupSignal, binding, wait);
    trace?.('journal-started');
    let state: WorkspaceCommandJournalState | undefined;
    if (lateOriginal) {
      const result = await firstWheelReceipt(lateOriginal, scope => lookup(waited, scope), signal);
      if (result.source === 'original') return consumeOriginal(result.response);
      state = result.state;
    } else {
      state = await lookup(waited);
    }
    // The first status can announce support before a renamed wheel receipt has synced.
    // Verify that same ID at the guest's durability barrier, including during recovery.
    if (wheel && !waited && isOriginalTerminalState(state, input) && state.supportsGuiReceiptWait === true) {
      await authorizeRead();
      state = await lookup(true);
    }
    trace?.(isOriginalTerminalState(state, input) ? 'journal-terminal' : 'journal-inconclusive');
    await authorizeResult();
    if (!isOriginalTerminalState(state, input)) return null;
    this.rememberSupervisor(key, state);
    trace?.('journal-selected');
    const result = await consume({
      binding, commandId: input.commandId, requestHash: input.requestHash, status: 'completed',
      response: structuredClone(state.response)
    });
    trace?.('consumed');

    return result;
  }

  private rememberSupervisor(key: string, state: WorkspaceCommandJournalState): void {
    this.waitingSupervisors.delete(key);
    if (state.supportsGuiReceiptWait === true) {
      if (this.waitingSupervisors.size >= 256) this.waitingSupervisors.delete(this.waitingSupervisors.keys().next().value!);
      this.waitingSupervisors.set(key, wheelJournalVerifier(state.wheelJournalVerifier));
    }
  }
}

async function observeWheelDelivery(delivery: Promise<unknown>, binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity,
  verifier: WheelJournalVerifier, checkConnection: NonNullable<WorkspaceRunnerInvocationRouter['hasCurrentPrivateGuiConnection']>,
  trace: ReturnType<typeof wheelReceiptTrace>, signal?: AbortSignal): Promise<{
    response?: WorkspaceCommandResponse;
    lateOriginal?: (scope: AbortSignal) => Promise<WorkspaceCommandResponse | undefined>;
  }> {
  trace?.('wait-started');
  const fromCurrentConnection = async (response: WorkspaceCommandResponse | undefined) => {
    if (!response) return undefined;
    const current = await checkConnection(binding.workspaceId, verifier.connectionId).catch(() => false);
    trace?.(current ? 'connection-current' : 'connection-stale');
    return current ? response : undefined;
  };
  const original = delivery.then(reply => {
    trace?.('original-arrived');
    const response = verifiedWheelResponse(reply, verifier, binding, input);
    trace?.(response ? 'signature-valid' : 'signature-unavailable');
    return response;
  }, () => {
    trace?.('original-failed');
    return undefined;
  });
  const response = await waitForWheelDelivery(original, signal);
  if (response === wheelWaitExpired) {
    trace?.('wait-expired');
    return { lateOriginal: async scope => fromCurrentConnection(await waitForSharedPromise(original, scope)) };
  }

  return { response: await fromCurrentConnection(response) };
}

/** Both candidates only read evidence. A single caller authorizes and consumes the winner. */
async function firstWheelReceipt(
  original: (signal: AbortSignal) => Promise<WorkspaceCommandResponse | undefined>,
  lookup: (signal: AbortSignal) => Promise<WorkspaceCommandJournalState | undefined>, signal?: AbortSignal,
) {
  const stop = new AbortController();
  const scope = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  try {
    scope.throwIfAborted();
    const journal = lookup(scope).then(state => ({ source: 'journal' as const, state }));
    const signed = original(scope).then(response => ({ source: 'original' as const, response }));
    const first = await waitForSharedPromise(Promise.race([journal, signed]), scope);
    if (first.source === 'journal') return first;
    if (first.response) return { source: 'original' as const, response: first.response };
    return await journal;
  } finally {
    // Cancels our outstanding status lookup or proof wait. The original input is never cancelled or dispatched again.
    stop.abort();
  }
}

/** A lost delivery acknowledgment must still allow an independent read while the original route is pending. */
const wheelWaitExpired = Symbol('wheel wait expired');
async function waitForWheelDelivery<T>(delivery: Promise<T>, signal?: AbortSignal): Promise<T | typeof wheelWaitExpired> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await waitForSharedPromise(Promise.race([delivery,
      new Promise<typeof wheelWaitExpired>(resolve => { timer = setTimeout(() => resolve(wheelWaitExpired), 300); })]), signal);
  } finally { clearTimeout(timer); }
}

function bindingKey(b: WorkspaceGuiBinding) { return JSON.stringify([b.workspaceId, b.generation, b.userId, b.parentRunId]); }

function isOriginalTerminalState(state: WorkspaceCommandJournalState | undefined, input: WorkspaceGuiCommandIdentity):
  state is WorkspaceCommandJournalState & { response: WorkspaceCommandResponse } {
  if (state?.status !== 'completed' || state.requestHash !== input.requestHash
    || state.response?.id !== input.commandId || state.response.action !== input.action
    || typeof state.response.success !== 'boolean') return false;
  return true;
}
