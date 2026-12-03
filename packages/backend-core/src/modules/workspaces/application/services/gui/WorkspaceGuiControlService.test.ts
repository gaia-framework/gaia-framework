import { isWorkspaceGuiControlBeforeSend } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { WorkspaceGuiControlError } from '../../../domain/models/WorkspaceGuiControl.js';
import { WorkspaceGuiInputDispatcher } from './WorkspaceGuiInputDispatcher.js';
import { LocalSocketInvocationRouter } from '../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RunLifecycleLookup } from '../../../../../shared/application/services/runs/RunLifecycleLookup.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import type { WorkspaceGuiBinding, WorkspaceGuiControl, WorkspaceGuiController } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiControlRepository } from '../../../domain/ports/repositories/WorkspaceGuiControlRepository.js';
import { WorkspaceGuiControlService } from './WorkspaceGuiControlService.js';
import { admitGuiInput, initialGuiControl } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiDeliveryRequest } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { WorkspaceGuiSocketOwnerAuthorization } from './WorkspaceGuiSocketOwnerAuthorization.js';
import { workspaceGuiHumanControllerId } from './WorkspaceGuiHumanIdentity.js';
import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import { requireWorkspaceGuiParentAuthority } from './WorkspaceGuiRunAuthority.js';
import type { WorkspaceGuiMachineWaitIdentity } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiWaitAuthority.js';
import type { WorkspaceGuiTerminalReceipt, WorkspaceGuiTerminalReceiptReader } from './WorkspaceGuiTerminalReceiptReader.js';

const binding: WorkspaceGuiBinding = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 1 };
const human: WorkspaceGuiController = { kind: 'human', sessionId: 'tab-one' };
const automation: WorkspaceGuiController = { kind: 'run', runId: binding.parentRunId };

class MemoryControls implements WorkspaceGuiControlRepository {
  state: WorkspaceGuiControl | null = null;

  async find(scope: WorkspaceGuiBinding) {
    return this.state && JSON.stringify(scope) === JSON.stringify(this.state.binding) ? structuredClone(this.state) : null;
  }

  async compareAndSwap(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl) {
    if (JSON.stringify(expected) !== JSON.stringify(this.state)) return false;
    this.state = structuredClone(next);
    return true;
  }
}

function fixture(receipts?: WorkspaceGuiTerminalReceiptReader) {
  const controls = new MemoryControls();
  const workspace: WorkspaceRun = {
    id: binding.workspaceId, userId: binding.userId, parentRunId: binding.parentRunId,
    generation: 1, conversationId: 'conversation', status: 'running', durable: true, gui: true,
    runnerImage: 'fixed-image', runnerProvider: 'docker', createdAt: new Date()
  };
  const parent = { conversationId: 'conversation', status: 'running', cancelRequestedAt: null as Date | null };
  const runs: RunLifecycleLookup = {
    getRunState: async (id, userId) =>
      id === binding.parentRunId && userId === binding.userId ? { ...parent } : null
  };
  const workspaces = {
    requireActiveRun: async (id: string, userId: string, runId?: string) => {
      if (id !== workspace.id || userId !== workspace.userId || runId !== workspace.parentRunId
        || workspace.status !== 'running') throw new Error('Workspace not active');
      return { ...workspace };
    }
  };
  const service = new WorkspaceGuiControlService(workspaces, runs, controls, receipts);

  return { service, controls, workspace, parent, workspaces, runs, reconnect: () => new WorkspaceGuiControlService(workspaces, runs, controls, receipts) };
}

function terminal(state: WorkspaceGuiControl, success = true): WorkspaceGuiTerminalReceipt {
  const pending = state.pendingInput;
  assert(pending);
  return {
    binding: { ...state.binding }, commandId: pending.commandId, requestHash: pending.requestHash,
    status: 'completed', response: { id: pending.commandId, action: pending.action, success }
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function admitted(test: ReturnType<typeof fixture>) {
  const control = await test.service.claim(binding, human);
  return test.service.admit(binding, human, control.revision, { operationId: 'original-input', action: 'gui_type', payload: { text: 'private input' } });
}

describe('WorkspaceGuiControlService', () => {
  it('refuses the old input socket epoch after handback and a fresh takeover by the same view', async () => {
    const test = fixture();
    const first = await test.service.claim(binding, human);
    const handed = await test.service.handoff(binding, first.revision, automation);
    const second = await test.service.handoff(binding, handed.revision, human);
    await assert.rejects(test.service.admitOrReadPending(binding, human, second.revision,
      { action: 'gui_type', operationId: 'stale', payload: { text: 'a' } }, undefined, undefined, first.epoch),
      (error: unknown) => error instanceof WorkspaceGuiControlError && error.code === 'control_conflict');
    assert.equal(test.controls.state?.epoch, second.epoch);
    assert.equal(test.controls.state?.pendingInput, undefined);
  });
  it('checks the live session after reading a just-delivered hold and before looking up its receipt', async () => {
    const test = fixture();
    const claimed = await test.service.claim(binding, human);
    const input = { operationId: 'letter', action: 'gui_type' as const, payload: { text: 'a' } };
    const { control } = await test.service.admitOrReadPending(binding, human, claimed.revision, input);
    const session = { userId: binding.userId, sessionId: 'login', authSessionVersion: 1, accessExpiresAt: Date.now() + 10_000 };
    let revoked = false;
    const findOriginalTerminalReceipt = sinon.stub().resolves(terminal(control));
    const service = new WorkspaceGuiControlService(test.workspaces, test.runs, test.controls, { findOriginalTerminalReceipt },
      { async requireActive() { if (revoked) throw Error('Session revoked'); } });
    sinon.stub(test.controls, 'find').callsFake(async () => {
      revoked = true;
      return structuredClone(control);
    });
    await assert.rejects(service.reconcileWithReceipt(binding, control.revision, undefined, session, Promise.resolve()), /Session revoked/);
    sinon.assert.notCalled(findOriginalTerminalReceipt);
    assert.deepEqual(test.controls.state, control);
  });

  it('proves type and screenshot rejection at original human branches before router delivery while preserving domain errors', async () => {
    const current = fixture();
    const held = await current.service.claim(binding, human);
    const router = sinon.createStubInstance(LocalSocketInvocationRouter);
    const dispatcher = new WorkspaceGuiInputDispatcher(current.service, router, { async findOriginalTerminalReceipt() { return null; } });
    await assert.rejects(dispatcher.dispatchForRun(binding, { providerToolCallId: 'new-type', action: 'gui_type', payload: { text: 'no' }, timeoutMs: 1000 }),
      error => error instanceof WorkspaceGuiControlError && error.code === 'control_conflict' && isWorkspaceGuiControlBeforeSend(error));
    await assert.rejects(dispatcher.observeForRun(binding, { providerToolCallId: 'new-image', action: 'gui_screenshot', payload: {}, timeoutMs: 1000 }),
      error => error instanceof WorkspaceGuiControlError && error.code === 'control_conflict' && isWorkspaceGuiControlBeforeSend(error));
    await assert.rejects(current.service.admitForRun(binding, held.revision, { providerToolCallId: 'racing-type', action: 'gui_type', payload: { text: 'no' } }),
      error => isWorkspaceGuiControlBeforeSend(error));
    assert.deepEqual(current.controls.state, held);
    sinon.assert.notCalled(router.invoke);
    await assert.rejects(current.service.claim({ ...binding, generation: 2 }, automation), error => !isWorkspaceGuiControlBeforeSend(error));
  });

  function waitClock() {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const monotonic = sinon.stub(performance, 'now').callsFake(() => clock.now);
    return {
      clock, restore() {
        monotonic.restore();
        clock.restore();
      }
    };
  }
  function reconnectWait(test: ReturnType<typeof fixture>, beforeRoute?: () => Promise<void>) {
    let routeReady = true;
    const machine: WorkspaceGuiMachineWaitIdentity = {
      machineId: 'machine', computerId: 'computer', userId: 'owner', assignmentGeneration: 1,
      credentialEpoch: 1, publicKeySha256: 'a'.repeat(64), architecture: 'linux/amd64', ensureOperationId: 'ensure', ensureRequestDigest: 'b'.repeat(64)
    };
    const workspaces = {
      requireActiveRun: async (...args: Parameters<typeof test.workspaces.requireActiveRun>) => {
        const run = await test.workspaces.requireActiveRun(...args);
        await beforeRoute?.();
        if (!routeReady) throw new MachineRouteUnavailableError();
        return run;
      },
      readGuiControlWaitAuthority: async (...args: Parameters<typeof test.workspaces.requireActiveRun>) => {
        const run = await test.workspaces.requireActiveRun(...args);
        await requireWorkspaceGuiParentAuthority(test.runs, run);
        return { run, machine: { ...machine } };
      },
    };
    return {
      service: new WorkspaceGuiControlService(workspaces, test.runs, test.controls), machine,
      route: (value: boolean) => { routeReady = value; }
    };
  }

  for (const initialGap of [false, true]) it(`preserves the original SQL epoch across ${initialGap ? 'initial' : 'mid-wait'} route unavailability`, async () => {
    const timer = waitClock();
    try {
      const test = fixture(), observer = reconnectWait(test);
      const initial = await test.service.claim(binding, automation);
      observer.route(!initialGap);
      let settled = false;
      const waiting = observer.service.waitForRunControl(binding, 5000);
      void waiting.then(() => { settled = true; }, () => { settled = true; });
      await timer.clock.tickAsync(0);
      const taken = await test.service.handoff(binding, initial.revision, human);
      observer.route(false);
      await timer.clock.tickAsync(250);
      const handed = await test.service.handoff(binding, taken.revision, automation);
      await timer.clock.tickAsync(250);
      assert.equal(settled, false);
      observer.route(true);
      await timer.clock.tickAsync(250);
      assert.deepEqual(await waiting, { status: 'run_control', generation: 1, epoch: handed.epoch, revision: handed.revision });
      assert.deepEqual(test.controls.state, handed);
    } finally { timer.restore(); }
  });

  it('captures its baseline before a route authorization await and preserves cancellation inside that await', async () => {
    const timer = waitClock(), entered = deferred<void>(), release = deferred<void>();
    try {
      const test = fixture();
      let first = true;
      const observer = reconnectWait(test, async () => {
        if (first) {
          first = false;
          entered.resolve();
          await release.promise;
        }
      });
      const initial = await test.service.claim(binding, automation);
      const waiting = observer.service.waitForRunControl(binding, 5000);
      await timer.clock.tickAsync(0);
      await entered.promise;
      const taken = await test.service.handoff(binding, initial.revision, human);
      const handed = await test.service.handoff(binding, taken.revision, automation);
      observer.route(false);
      release.resolve();
      await timer.clock.tickAsync(0);
      observer.route(true);
      await timer.clock.tickAsync(250);
      assert.deepEqual(await waiting, { status: 'run_control', generation: 1, epoch: handed.epoch, revision: handed.revision });

      const held = deferred<void>(), abort = new AbortController(), reason = new Error('Original cancellation');
      const pending = reconnectWait(test, () => held.promise).service.waitForRunControl(binding, 5000, abort.signal);
      const refused = assert.rejects(pending, error => error === reason);
      await timer.clock.tickAsync(0);
      abort.abort(reason);
      await refused;
      held.resolve();
      await timer.clock.tickAsync(0);
      assert.deepEqual(test.controls.state, handed);
    } finally {
      release.resolve();
      timer.restore();
    }
  });

  for (const field of ['machineId', 'assignmentGeneration', 'credentialEpoch', 'publicKeySha256', 'ensureOperationId'] as const) {
    it(`refuses ${field} rollover while its route is unavailable`, async () => {
      const timer = waitClock();
      try {
        const test = fixture(), observer = reconnectWait(test);
        await test.service.claim(binding, human);
        observer.route(false);
        const waiting = observer.service.waitForRunControl(binding, 5000), refused = assert.rejects(waiting, /authority_unavailable/);
        await timer.clock.tickAsync(0);
        if (field === 'assignmentGeneration' || field === 'credentialEpoch') observer.machine[field]++;
        else observer.machine[field] += '-changed';
        await timer.clock.tickAsync(250);
        await refused;
      } finally { timer.restore(); }
    });
  }

  it('preserves cancellation and the original timeout during route gaps without returning control', async () => {
    const timer = waitClock();
    try {
      const test = fixture(), observer = reconnectWait(test);
      const before = await test.service.claim(binding, human);
      observer.route(false);
      const abort = new AbortController(), reason = new Error('Original cancellation');
      const waiting = observer.service.waitForRunControl(binding, 5000, abort.signal), rejected = assert.rejects(waiting, error => error === reason);
      await timer.clock.tickAsync(250);
      abort.abort(reason);
      await rejected;
      const timed = observer.service.waitForRunControl(binding, 1000);
      await timer.clock.tickAsync(1000);
      assert.deepEqual(await timed, { status: 'timed_out' });
      assert.deepEqual(test.controls.state, before);
    } finally { timer.restore(); }
  });

  it('keeps parent termination and mutation refusal immediate during route gaps', async () => {
    const timer = waitClock();
    try {
      const test = fixture(), observer = reconnectWait(test);
      const before = await test.service.claim(binding, human);
      observer.route(false);
      await assert.rejects(observer.service.handoff(binding, before.revision, automation), MachineRouteUnavailableError);
      const waiting = observer.service.waitForRunControl(binding, 5000), refused = assert.rejects(waiting, /authority_unavailable/);
      await timer.clock.tickAsync(0);
      test.parent.status = 'completed';
      await timer.clock.tickAsync(250);
      await refused;
      assert.deepEqual(test.controls.state, before);
    } finally { timer.restore(); }
  });

  for (const initial of ['absent', 'run', 'human'] as const) {
    it(`waits for explicit same-Run handback from ${initial}, including a complete cycle on another instance between polls`, async () => {
      const timer = waitClock();
      try {
        const test = fixture();
        if (initial !== 'absent') await test.service.claim(binding, initial === 'run' ? automation : human);
        let settled = false;
        const waiting = test.service.waitForRunControl(binding, 5000);
        void waiting.then(() => { settled = true; }, () => { settled = true; });
        await timer.clock.tickAsync(250);
        assert.equal(settled, false, 'Initial Run-owned/absent/human state is not a handback');
        const other = test.reconnect();
        let current = test.controls.state;
        if (!current) current = await other.claim(binding, human);
        else if (current.controller.kind === 'run') current = await other.handoff(binding, current.revision, human);
        current = await other.handoff(binding, current.revision, automation);
        // handoffGuiControl/assertGuiControlTransition advance epoch ONLY on a
        // controller change; assertGuiController permits only this parent Run.
        // Run→same Run cannot skip human control, even between SQL observations.
        await timer.clock.tickAsync(250);
        assert.deepEqual(await waiting, { status: 'run_control', generation: 1, epoch: current.epoch, revision: current.revision });
      } finally { timer.restore(); }
    });
  }

  it('never reports handback while an input is unresolved and requires the actual terminal receipt before handoff', async () => {
    const timer = waitClock();
    try {
      let receipt: WorkspaceGuiTerminalReceipt | null = null;
      const test = fixture({ findOriginalTerminalReceipt: async () => receipt });
      const pending = await admitted(test);
      let settled = false;
      const waiting = test.service.waitForRunControl(binding, 5000);
      void waiting.then(() => { settled = true; }, () => { settled = true; });
      await timer.clock.tickAsync(250);
      await assert.rejects(test.reconnect().handoff(binding, pending.revision, automation), /input_unresolved/);
      await assert.rejects(test.reconnect().reconcile(binding, pending.revision), /input_unresolved/);
      assert.equal(settled, false);
      receipt = terminal(pending);
      const resolved = await test.reconnect().reconcile(binding, pending.revision);
      const returned = await test.reconnect().handoff(binding, resolved.revision, automation);
      // A concurrently admitted Run input is still an outstanding effect, not a clean handback.
      const runInput = await test.reconnect().admitForRun(binding, returned.revision,
        { providerToolCallId: 'other-call', action: 'gui_click', payload: { x: 1, y: 1 } });
      await timer.clock.tickAsync(250);
      assert.equal(settled, false);
      receipt = terminal(runInput, false);
      const clean = await test.reconnect().reconcile(binding, runInput.revision);
      await timer.clock.tickAsync(250);
      assert.deepEqual(await waiting, { status: 'run_control', generation: 1, epoch: clean.epoch, revision: clean.revision });
    } finally { timer.restore(); }
  });

  it('keeps one bounded deadline and refuses a handback read that settles late', async () => {
    const timer = waitClock();
    try {
      const test = fixture();
      const initial = await test.service.claim(binding, human);
      const waiting = test.service.waitForRunControl(binding, 1000);
      await timer.clock.tickAsync(0);
      const held = deferred<WorkspaceGuiControl | null>();
      sinon.stub(test.controls, 'find').returns(held.promise);
      await timer.clock.tickAsync(1000);
      assert.deepEqual(await waiting, { status: 'timed_out' });
      held.resolve({ ...initial, controller: automation, epoch: 2, revision: 2 });
      await timer.clock.tickAsync(0);
    } finally { timer.restore(); }
  });

  for (const change of ['cancel', 'generation', 'parent', 'workspace', 'reset'] as const) {
    it(`fails closed on fresh ${change} authority/state drift while waiting`, async () => {
      const timer = waitClock();
      try {
        const test = fixture();
        await test.service.claim(binding, human);
        const waiting = test.service.waitForRunControl(binding, 5000);
        const refused = assert.rejects(waiting);
        await timer.clock.tickAsync(0);
        if (change === 'cancel') test.parent.cancelRequestedAt = new Date();
        if (change === 'generation') test.workspace.generation = 2;
        if (change === 'parent') test.parent.status = 'completed';
        if (change === 'workspace') test.workspace.status = 'retained';
        if (change === 'reset') test.controls.state = null;
        await timer.clock.tickAsync(250);
        await refused;
      } finally { timer.restore(); }
    });
  }

  it('cancels this observation without changing controller state or waiting for its timeout', async () => {
    const timer = waitClock();
    try {
      const test = fixture();
      const control = await test.service.claim(binding, human);
      const abort = new AbortController(), reason = new Error('Run execution cancelled');
      const waiting = test.service.waitForRunControl(binding, 5000, abort.signal);
      const refused = assert.rejects(waiting, error => error === reason);
      await timer.clock.tickAsync(0);
      abort.abort(reason);
      await refused;
      assert.deepEqual(test.controls.state, control);
    } finally { timer.restore(); }
  });

  it('derives the exact existing Run recovery command ID internally for AI input', async () => {
    const test = fixture(), control = await test.service.claim(binding, automation);
    const action = 'gui_type', payload = { text: 'approved text' }, providerToolCallId = 'call-original';
    const pending = await test.service.admitForRun(binding, control.revision, { providerToolCallId, action, payload });
    assert.equal(pending.pendingInput?.commandId, workspaceCommandId(binding.parentRunId, providerToolCallId, action));
    assert.equal(pending.pendingInput?.requestHash, workspaceCommandHash(action, payload));
    assert.equal(pending.pendingInput?.epoch, control.epoch);
  });

  it('cannot admit AI input while a human controls the workspace or through the human operation-ID method', async () => {
    const test = fixture(), control = await test.service.claim(binding, human);
    await assert.rejects(test.service.admitForRun(binding, control.revision,
      { providerToolCallId: 'call-one', action: 'gui_click', payload: { x: 4, y: 4 } }), /control_conflict/);
    await assert.rejects(test.service.admit(binding, automation, control.revision,
      { operationId: 'raw-operation', action: 'gui_click', payload: { x: 4, y: 4 } }), /invalid_control/);
    assert.equal(test.controls.state?.pendingInput, undefined);
  });

  it('refuses a stale AI revision after explicit handoff and preserves Run recovery identity after handoff back', async () => {
    const test = fixture(), first = await test.service.claim(binding, automation);
    const next = await test.service.handoff(binding, first.revision, human);
    const input = { providerToolCallId: 'call-retained', action: 'gui_click' as const, payload: { x: 4, y: 4 } };
    await assert.rejects(test.service.admitForRun(binding, first.revision, input), /control_conflict/);
    const returned = await test.service.handoff(binding, next.revision, automation);
    const pending = await test.service.admitForRun(binding, returned.revision, input);
    assert.equal(pending.pendingInput?.commandId, workspaceCommandId(binding.parentRunId, input.providerToolCallId, input.action));
    assert.equal(pending.pendingInput?.epoch, returned.epoch);
    assert.equal(returned.epoch, first.epoch + 2);
  });

  it('retains an unknown AI input and never replaces its original Run recovery ID', async () => {
    const test = fixture({ findOriginalTerminalReceipt: async () => null });
    const first = await test.service.claim(binding, automation);
    const pending = await test.service.admitForRun(binding, first.revision,
      { providerToolCallId: 'call-unknown', action: 'gui_type', payload: { text: 'original' } });
    await assert.rejects(test.reconnect().reconcile(binding, pending.revision), /input_unresolved/);
    await assert.rejects(test.service.handoff(binding, pending.revision, human), /input_unresolved/);
    await assert.rejects(test.service.admitForRun(binding, pending.revision,
      { providerToolCallId: 'call-replacement', action: 'gui_type', payload: { text: 'replacement' } }), /input_unresolved/);
    assert.deepEqual(test.controls.state, pending);
  });

  it('keeps human input IDs separate from the AI recovery namespace', async () => {
    const test = fixture(), first = await test.service.claim(binding, human);
    const pending = await test.service.admit(binding, human, first.revision,
      { operationId: 'same-id', action: 'gui_click', payload: { x: 1, y: 1 } });
    assert.equal(pending.pendingInput?.commandId,
      workspaceCommandId(binding.workspaceId, `${binding.generation}:${first.epoch}:human:${human.sessionId}:same-id`, 'gui_click'));
    assert.notEqual(pending.pendingInput?.commandId, workspaceCommandId(binding.parentRunId, 'same-id', 'gui_click'));
  });

  it('captures provider invocation and payload identity before asynchronous owner lookup', async () => {
    const test = fixture(), first = await test.service.claim(binding, automation);
    const input = { providerToolCallId: 'original-call', action: 'gui_type' as const, payload: { text: 'original' } };
    const result = test.service.admitForRun(binding, first.revision, input);
    input.providerToolCallId = 'mutated-call';
    input.payload.text = 'mutated';
    const pending = await result;
    assert.equal(pending.pendingInput?.commandId, workspaceCommandId(binding.parentRunId, 'original-call', 'gui_type'));
    assert.equal(pending.pendingInput?.requestHash, workspaceCommandHash('gui_type', { text: 'original' }));
  });

  for (const providerToolCallId of ['', ' ', 'x'.repeat(513)]) {
    it(`refuses an invalid AI invocation identity of length ${providerToolCallId.length}`, async () => {
      const test = fixture(), first = await test.service.claim(binding, automation);
      await assert.rejects(test.service.admitForRun(binding, first.revision,
        { providerToolCallId, action: 'gui_click', payload: { x: 1, y: 1 } }), /invalid_control/);
      assert.equal(test.controls.state?.pendingInput, undefined);
    });
  }

  it('allows one of two initial controller claims and requires explicit handoff for the loser', async () => {
    const test = fixture();
    const outcomes = await Promise.allSettled([test.service.claim(binding, human), test.service.claim(binding, automation)]);
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(test.controls.state?.epoch, 1);
    assert.equal(test.controls.state?.revision, 1);
  });

  it('increments the controller epoch and refuses stale input after explicit handoff', async () => {
    const test = fixture(), first = await test.service.claim(binding, human);
    const next = await test.service.handoff(binding, first.revision, automation);
    assert.equal(next.epoch, first.epoch + 1);
    await assert.rejects(test.service.admit(binding, human, first.revision,
      { operationId: 'stale', action: 'gui_click', payload: { x: 5, y: 5 } }), /control_conflict/);
    await assert.rejects(test.service.admit(binding, human, next.revision,
      { operationId: 'wrong-controller', action: 'gui_click', payload: { x: 5, y: 5 } }), /control_conflict/);
    assert.equal(test.controls.state?.pendingInput, undefined);
  });

  it('holds one pending input through reconnect, unknown results and attempted handoff', async () => {
    const test = fixture({ findOriginalTerminalReceipt: async () => null }), pending = await admitted(test);
    const reconnect = test.reconnect();
    assert.deepEqual((await reconnect.inspect(binding))?.pendingInput, pending.pendingInput);
    await assert.rejects(reconnect.reconcile(binding, pending.revision), /input_unresolved/);
    await assert.rejects(reconnect.handoff(binding, pending.revision, automation), /input_unresolved/);
    await assert.rejects(reconnect.admit(binding, human, pending.revision,
      { operationId: 'another', action: 'gui_type', payload: { text: 'second' } }), /input_unresolved/);
    assert.deepEqual(test.controls.state, pending);
    assert(!JSON.stringify(pending).includes('private input'));
  });

  it('fails closed without a concrete trusted original receipt reader', async () => {
    const test = fixture(), pending = await admitted(test);
    await assert.rejects(test.service.reconcile(binding, pending.revision), /receipt_unavailable/);
    assert.deepEqual(test.controls.state, pending);
  });

  it('retains the pending input after a receipt-read timeout or disconnection', async () => {
    const test = fixture({ findOriginalTerminalReceipt: async () => { throw new Error('receipt connection lost'); } });
    const pending = await admitted(test);
    await assert.rejects(test.service.reconcile(binding, pending.revision), /receipt connection lost/);
    assert.deepEqual(test.controls.state, pending);
    await assert.rejects(test.reconnect().handoff(binding, pending.revision, automation), /input_unresolved/);
  });

  it('resolves exactly once when two observers reconcile the same original terminal receipt', async () => {
    let receipt: WorkspaceGuiTerminalReceipt | null = null;
    const test = fixture({ findOriginalTerminalReceipt: async () => receipt });
    const pending = await admitted(test);
    receipt = terminal(pending);
    const outcomes = await Promise.allSettled([
      test.service.reconcile(binding, pending.revision), test.reconnect().reconcile(binding, pending.revision),
    ]);
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(test.controls.state?.revision, pending.revision + 1);
    assert.equal(test.controls.state?.pendingInput, undefined);
  });

  for (const mismatch of ['workspace', 'owner', 'generation', 'parent', 'command', 'hash', 'response-id', 'action', 'not-terminal', 'boolean'] as const) {
    it(`retains the hold for an original-receipt ${mismatch} mismatch`, async () => {
      let receipt: WorkspaceGuiTerminalReceipt | null = null;
      const test = fixture({ findOriginalTerminalReceipt: async () => receipt }), pending = await admitted(test);
      const original = terminal(pending);
      const changed = {
        workspace: { ...original, binding: { ...binding, workspaceId: 'another-workspace' } },
        owner: { ...original, binding: { ...binding, userId: 'another-owner' } },
        generation: { ...original, binding: { ...binding, generation: 2 } },
        parent: { ...original, binding: { ...binding, parentRunId: 'another-run' } },
        command: { ...original, commandId: '0'.repeat(64) },
        hash: { ...original, requestHash: '0'.repeat(64) },
        'response-id': { ...original, response: { ...original.response, id: 'another-command' } },
        action: { ...original, response: { ...original.response, action: 'gui_click' } },
        'not-terminal': { ...original, status: 'running' },
        boolean: { ...original, response: { ...original.response, success: 'true' } },
      }[mismatch];
      receipt = changed as WorkspaceGuiTerminalReceipt;
      await assert.rejects(test.service.reconcile(binding, pending.revision), /input_unresolved/);
      assert.deepEqual(test.controls.state, pending);
    });
  }

  for (const success of [true, false]) {
    it(`resolves only the exact original terminal receipt (success=${success}) before handoff`, async () => {
      let original: WorkspaceGuiTerminalReceipt | null = null;
      const test = fixture({
        findOriginalTerminalReceipt: async (scope, input) => {
          assert.deepEqual(scope, binding);
          assert.deepEqual(input, test.controls.state?.pendingInput);
          return original;
        }
      });
      const pending = await admitted(test);
      original = terminal(pending, success);
      const resolved = await test.service.reconcile(binding, pending.revision);
      assert.equal(resolved.pendingInput, undefined);
      assert.equal(resolved.revision, pending.revision + 1);
      assert.equal(resolved.epoch, pending.epoch);
      const next = await test.service.handoff(binding, resolved.revision, automation);
      assert.equal(next.epoch, pending.epoch + 1);
    });
  }

  it('rechecks Run authority after delayed receipt lookup and retains the input after cancellation', async () => {
    const entered = deferred<void>(), read = deferred<WorkspaceGuiTerminalReceipt | null>();
    const test = fixture({
      findOriginalTerminalReceipt: async () => {
        entered.resolve();
        return read.promise;
      }
    });
    const pending = await admitted(test);
    const outcome = test.service.reconcile(binding, pending.revision).then(() => null, (error: unknown) => error);
    await entered.promise;
    test.parent.status = 'cancelled';
    read.resolve(terminal(pending));
    assert.match(String(await outcome), /authority_unavailable/);
    assert.deepEqual(test.controls.state, pending);
  });

  it('refuses an old generation during delayed receipt lookup', async () => {
    const entered = deferred<void>(), read = deferred<WorkspaceGuiTerminalReceipt | null>();
    const test = fixture({
      findOriginalTerminalReceipt: async () => {
        entered.resolve();
        return read.promise;
      }
    });
    const pending = await admitted(test);
    const outcome = test.service.reconcile(binding, pending.revision).then(() => null, (error: unknown) => error);
    await entered.promise;
    test.workspace.generation = 2;
    read.resolve(terminal(pending));
    assert.match(String(await outcome), /authority_unavailable/);
    assert.deepEqual(test.controls.state, pending);
  });

  it('does not trust receipt-reader mutation of its supplied binding and request copies', async () => {
    let original: WorkspaceGuiTerminalReceipt | null = null;
    const test = fixture({
      findOriginalTerminalReceipt: async (scope, input) => {
        Object.assign(scope, { generation: 2 });
        Object.assign(input, { requestHash: '0'.repeat(64) });
        return original ? { ...original, binding: scope, requestHash: input.requestHash } : null;
      }
    });
    const pending = await admitted(test);
    original = terminal(pending);
    await assert.rejects(test.service.reconcile(binding, pending.revision), /input_unresolved/);
    assert.deepEqual(test.controls.state, pending);
  });

  it('rejects wrong-owner and wrong-Run attempts without creating controller state', async () => {
    const test = fixture();
    await assert.rejects(test.service.claim({ ...binding, userId: 'other' }, human));
    await assert.rejects(test.service.claim({ ...binding, parentRunId: 'other' }, human));
    await assert.rejects(test.service.claim(binding, { kind: 'run', runId: 'other' }), /invalid_control/);
    assert.equal(test.controls.state, null);
  });

  it('rejects headless/non-durable workspaces and unrelated controlling conversations', async () => {
    const test = fixture();
    test.workspace.gui = false;
    await assert.rejects(test.service.claim(binding, human), /authority_unavailable/);
    test.workspace.gui = true;
    test.workspace.durable = false;
    await assert.rejects(test.service.claim(binding, human), /authority_unavailable/);
    test.workspace.durable = true;
    test.parent.conversationId = 'other';
    await assert.rejects(test.service.claim(binding, human), /authority_unavailable/);
    assert.equal(test.controls.state, null);
  });
});

describe('Socket-owner GUI delivery authorization', () => {
  function ownerFixture(kind: 'human' | 'run' = 'human') {
    const test = fixture(), viewId = randomUUID(), operationId = randomUUID();
    const session = { userId: binding.userId, sessionId: 'verified-human-session', authSessionVersion: 1, accessExpiresAt: Date.now() + 60_000 };
    const actor: WorkspaceGuiDeliveryRequest['actor'] = kind === 'human'
      ? { version: 1, kind, session, viewId, operationId }
      : { version: 1, kind, runId: binding.parentRunId, providerToolCallId: 'original-tool-call' };
    const controller: WorkspaceGuiController = actor.kind === 'human'
      ? { kind: 'human', sessionId: workspaceGuiHumanControllerId(session, binding, viewId) } : automation;
    const id = actor.kind === 'human'
      ? workspaceCommandId(binding.workspaceId, `${binding.generation}:1:human:${controller.kind === 'human' ? controller.sessionId : ''}:${operationId}`, 'gui_type')
      : workspaceCommandId(binding.parentRunId, actor.providerToolCallId, 'gui_type');
    const request: WorkspaceGuiDeliveryRequest = {
      binding: { ...binding }, commandId: id, action: 'gui_type',
      payload: { text: 'original text' }, actor, expectedEpoch: 1
    };
    test.controls.state = admitGuiInput(initialGuiControl(binding, controller), 1, controller,
      { commandId: id, requestHash: workspaceCommandHash(request.action, request.payload), action: 'gui_type', epoch: 1 });
    const sessions = { requireActive: sinon.stub().resolves() }, classifier = sinon.stub().returns('private');
    const writes = sinon.spy(test.controls, 'compareAndSwap'), reads = sinon.spy(test.controls, 'find');
    const workspaceReads = sinon.spy(test.workspaces, 'requireActiveRun'), parentReads = sinon.spy(test.runs, 'getRunState');
    const authority = new WorkspaceGuiSocketOwnerAuthorization(() => test.workspaces, test.runs, test.controls, sessions, classifier);
    const authorize = (request: WorkspaceGuiDeliveryRequest, ownerMode: 'private' | 'legacy' = 'private') => authority.authorize(request, ownerMode);

    return { ...test, request, session, controller, sessions, classifier, writes, reads, workspaceReads, parentReads, authority, authorize };
  }

  it('only forwards a drag sample for the current human view, epoch and still-held original command', async () => {
    const test = ownerFixture('human');
    const actor = test.request.actor;
    assert(actor.kind === 'human' && test.controller.kind === 'human');
    const dragId = workspaceCommandId(binding.workspaceId,
      [binding.generation, 1, 'human', test.controller.sessionId, actor.operationId].join(':'), 'gui_drag');
    test.controls.state = admitGuiInput(initialGuiControl(binding, test.controller), 1, test.controller, {
      commandId: dragId, requestHash: workspaceCommandHash('gui_drag', {}), action: 'gui_drag', epoch: 1
    });
    const proof: WorkspaceGuiDeliveryRequest = {
      ...test.request, action: 'gui_drag_progress',
      commandId: workspaceCommandId(dragId, '1', 'gui_drag_progress'),
      payload: { dragId, sequence: 1, x: 4, y: 5, release: false }
    };
    const ingress = new WorkspaceGuiControlService(test.workspaces, test.runs, test.controls, undefined, test.sessions);
    const view = test.controller.sessionId;
    const check = (operation = actor.operationId, epoch = 1, controller = view) =>
      ingress.requireHeldPointer(binding, controller, epoch, operation, actor.session);
    await check();
    await assert.rejects(check(randomUUID()));
    await assert.rejects(check(actor.operationId, 2));
    await assert.rejects(check(actor.operationId, 1, 'other-view'));
    await test.authorize(proof);
    await assert.rejects(test.authorize({ ...proof, actor: { ...actor, viewId: 'other-view' } }));
    await assert.rejects(test.authorize({ ...proof, expectedEpoch: 2 }));
    await assert.rejects(test.authorize(proof, 'legacy'));
    test.controls.state = initialGuiControl(binding, test.controller);
    await assert.rejects(test.authorize(proof));
    await assert.rejects(check());
    sinon.assert.notCalled(test.writes);
  });

  for (const kind of ['human', 'run'] as const) {
    it(`admits only the already pending original ${kind} mutation without writing control or journal state`, async () => {
      const test = ownerFixture(kind), before = structuredClone(test.controls.state);
      await test.authorize(test.request);
      assert.deepEqual(test.controls.state, before);
      sinon.assert.notCalled(test.writes);
      sinon.assert.calledOnce(test.reads);
      sinon.assert.calledOnce(test.classifier);
      sinon.assert.calledOnce(test.workspaceReads);
      sinon.assert.calledTwice(test.parentReads);
      if (kind === 'human') sinon.assert.calledOnce(test.sessions.requireActive);
      else sinon.assert.notCalled(test.sessions.requireActive);
    });
  }

  it('allows a live watching owner screenshot without claiming another controller or adding a pending slot', async () => {
    const test = ownerFixture(), actor = test.request.actor;
    assert.equal(actor.kind, 'human');
    if (actor.kind !== 'human') throw new Error('Expected human fixture');
    test.controls.state = { ...test.controls.state!, controller: { kind: 'human', sessionId: 'another-owner-view' } };
    const before = structuredClone(test.controls.state), controllerId = workspaceGuiHumanControllerId(actor.session, binding, actor.viewId);
    const request: WorkspaceGuiDeliveryRequest = {
      binding: { ...binding }, actor, action: 'gui_screenshot', payload: {},
      commandId: workspaceCommandId(binding.workspaceId, `${binding.generation}:human-observation:${controllerId}:${actor.operationId}`, 'gui_screenshot')
    };
    await test.authorize(request);
    sinon.assert.notCalled(test.reads);
    sinon.assert.notCalled(test.writes);
    assert.deepEqual(test.controls.state, before);
    test.sessions.requireActive.resetHistory();
    test.classifier.callsFake(() => {
      test.sessions.requireActive.rejects(new Error('SYNTHETIC_SESSION_REVOKED'));
      return 'private';
    });
    await assert.rejects(test.authorize(request), /SESSION_REVOKED/);
    assert.deepEqual(test.controls.state, before);
  });

  it('refuses changed command, payload, action, epoch, human view or original operation identity', async () => {
    const test = ownerFixture(), actor = test.request.actor;
    if (actor.kind !== 'human') throw new Error('Expected human fixture');
    const before = structuredClone(test.controls.state);
    for (const change of [{ commandId: '0'.repeat(64) }, { payload: { text: 'replacement text' } }, { expectedEpoch: 2 },
    { action: 'gui_keypress' as const, payload: { keys: ['Enter'] } }, { actor: { ...actor, viewId: randomUUID() } },
    { actor: { ...actor, operationId: randomUUID() } }, { actor: { ...actor, session: { ...actor.session, sessionId: 'different-session' } } }]) {
      await assert.rejects(test.authorize({ ...test.request, ...change }), /input_unresolved/);
    }
    assert.deepEqual(test.controls.state, before);
    sinon.assert.notCalled(test.writes);
    const run = ownerFixture('run'), runActor = run.request.actor;
    if (runActor.kind !== 'run') throw new Error('Expected Run fixture');
    await assert.rejects(run.authorize({
      ...run.request,
      actor: { ...runActor, providerToolCallId: 'replacement-tool-call' }
    }), /input_unresolved/);
  });

  it('fences only the stored human input in this workspace and epoch', async () => {
    const test = ownerFixture('human');
    const pending = test.controls.state!.pendingInput!;
    const payload = { commandId: pending.commandId, action: pending.action, requestHash: pending.requestHash };
    const request: WorkspaceGuiDeliveryRequest = {
      ...test.request, action: 'gui_fence_pending', payload,
      commandId: workspaceCommandId(pending.commandId, pending.requestHash, 'gui_fence_pending')
    };
    await test.authorize(request);
    for (const forbidden of [{ ...request, expectedEpoch: 2 }, { ...request, commandId: '0'.repeat(64) },
    { ...request, payload: { ...payload, action: 'gui_move' } }, { ...request, payload: { ...payload, requestHash: 'a'.repeat(64) } }]) {
      await assert.rejects(test.authorize(forbidden));
    }
    await assert.rejects(test.authorize(request, 'legacy'));
    test.sessions.requireActive.rejects(Error('Session revoked'));
    await assert.rejects(test.authorize(request), /Session revoked/);
  });

  it('refuses foreign human users or AI Run identities before machine admission', async () => {
    const test = ownerFixture(), actor = test.request.actor;
    if (actor.kind !== 'human') throw new Error('Expected human fixture');
    await assert.rejects(test.authorize({ ...test.request, actor: { ...actor, session: { ...actor.session, userId: 'other-owner' } } }));
    await assert.rejects(test.authorize({ ...test.request, actor: { version: 1, kind: 'run', runId: 'other-run', providerToolCallId: 'original-tool-call' } }));
    sinon.assert.notCalled(test.classifier);
    sinon.assert.notCalled(test.writes);
  });

  it('reads the exact original pending tuple after machine authorization', async () => {
    for (const change of ['released', 'controller', 'hash', 'action', 'epoch'] as const) {
      const test = ownerFixture();
      test.classifier.callsFake(() => {
        const current = test.controls.state!;
        if (change === 'released') test.controls.state = { ...current, pendingInput: undefined };
        if (change === 'controller') test.controls.state = { ...current, controller: automation };
        if (change === 'hash') test.controls.state = { ...current, pendingInput: { ...current.pendingInput!, requestHash: 'f'.repeat(64) } };
        if (change === 'action') test.controls.state = { ...current, pendingInput: { ...current.pendingInput!, action: 'gui_keypress' } };
        if (change === 'epoch') test.controls.state = { ...current, epoch: 2, pendingInput: { ...current.pendingInput!, epoch: 2 } };
        return 'private';
      });
      await assert.rejects(test.authorize(test.request), /input_unresolved/);
      sinon.assert.notCalled(test.writes);
    }
  });

  it('refuses cancellation, session revocation, changed workspace identity or unavailable assignment during queued authorization', async () => {
    for (const change of ['cancel', 'session', 'workspace', 'assignment'] as const) {
      const test = ownerFixture(), entered = deferred<void>(), release = deferred<void>();
      let active = true;
      test.sessions.requireActive.callsFake(async () => { if (!active) throw new Error('SYNTHETIC_SESSION_REVOKED'); });
      const requireActive = test.workspaces.requireActiveRun.bind(test.workspaces);
      let assigned = true;
      test.workspaceReads.restore();
      sinon.stub(test.workspaces, 'requireActiveRun').callsFake(async (...args) => {
        entered.resolve();
        await release.promise;
        if (!assigned) throw new Error('SYNTHETIC_ASSIGNMENT_REVOKED');
        return requireActive(...args);
      });
      const checking = test.authorize(test.request);
      await entered.promise;
      if (change === 'cancel') test.parent.cancelRequestedAt = new Date();
      if (change === 'session') active = false;
      if (change === 'workspace') test.workspace.parentRunId = 'different-parent';
      if (change === 'assignment') assigned = false;
      release.resolve();
      await assert.rejects(checking);
      sinon.assert.notCalled(test.writes);
    }
  });

  it('fails closed for malformed actors and never treats journal status as a GUI mutation', async () => {
    const test = ownerFixture();
    for (const value of [{ ...test.request, actor: { ...test.request.actor, version: 2 } },
    { ...test.request, action: 'command_status' }, { ...test.request, expectedEpoch: undefined },
    { ...test.request, actor: { ...test.request.actor, unexpectedAuthority: true } }]) {
      await assert.rejects(test.authorize(value as unknown as WorkspaceGuiDeliveryRequest));
    }
    sinon.assert.notCalled(test.classifier);
    sinon.assert.notCalled(test.writes);
  });

  it('refuses a cancelled parent after final session lookup and rejects expired sessions cheaply', async () => {
    const test = ownerFixture();
    test.sessions.requireActive.callsFake(async () => { test.parent.cancelRequestedAt = new Date(); });
    await assert.rejects(test.authorize(test.request), /authority_unavailable/);
    sinon.assert.calledOnce(test.workspaceReads);
    sinon.assert.calledOnce(test.reads);
    sinon.assert.calledOnce(test.sessions.requireActive);
    const expired = ownerFixture(), actor = expired.request.actor;
    if (actor.kind !== 'human') throw new Error('Expected human fixture');
    await assert.rejects(expired.authorize({
      ...expired.request,
      actor: { ...actor, session: { ...actor.session, accessExpiresAt: Date.now() - 1 } }
    }));
    sinon.assert.notCalled(expired.workspaceReads);
    sinon.assert.notCalled(expired.writes);
    const legacy = ownerFixture();
    legacy.classifier.throws(new Error('SYNTHETIC_PRIVATE_PROFILE_REQUIRED'));
    await assert.rejects(legacy.authorize(legacy.request), /PRIVATE_PROFILE_REQUIRED/);
    sinon.assert.calledOnce(legacy.workspaceReads);
    sinon.assert.notCalled(legacy.reads);
    sinon.assert.notCalled(legacy.writes);
  });

  it('preserves versioned AI input and observation on an owner-classified ordinary legacy VNC socket', async () => {
    const test = ownerFixture('run'), actor = test.request.actor;
    if (actor.kind !== 'run') throw new Error('Expected Run fixture');
    // Root's classifier owns the positive immutable host-profile/historical-row and server-observed VNC checks.
    test.workspace.vncHostPort = '59001';
    test.classifier.returns('legacy');
    const before = structuredClone(test.controls.state);
    await test.authorize(test.request, 'legacy');
    assert.deepEqual(test.controls.state, before);
    sinon.assert.calledOnce(test.workspaceReads);
    sinon.assert.calledOnce(test.classifier);
    sinon.assert.calledOnce(test.reads);
    sinon.assert.notCalled(test.sessions.requireActive);
    sinon.assert.notCalled(test.writes);
    const observation: WorkspaceGuiDeliveryRequest = {
      binding: { ...binding }, actor, action: 'gui_screenshot', payload: {},
      commandId: workspaceCommandId(binding.parentRunId, actor.providerToolCallId, 'gui_screenshot')
    };
    test.reads.resetHistory();
    await test.authorize(observation, 'legacy');
    sinon.assert.notCalled(test.reads);
    sinon.assert.notCalled(test.writes);
    assert.deepEqual(test.controls.state, before);
    test.controls.state = null;
    await assert.rejects(test.authorize(test.request, 'legacy'), /input_unresolved/);
    test.controls.state = before;
    await assert.rejects(test.authorize({ ...test.request, payload: { text: 'replacement' } }, 'legacy'), /input_unresolved/);
    test.parent.cancelRequestedAt = new Date();
    await assert.rejects(test.authorize(test.request, 'legacy'), /authority_unavailable/);
  });

  it('refuses human legacy input/observation and refuses any workspace/socket mode mismatch', async () => {
    const human = ownerFixture();
    human.classifier.returns('legacy');
    await assert.rejects(human.authorize(human.request, 'legacy'), /authority_unavailable/);
    await assert.rejects(human.authorize({ ...human.request, action: 'gui_screenshot', payload: {}, expectedEpoch: undefined }, 'legacy'), /authority_unavailable/);
    sinon.assert.notCalled(human.workspaceReads);
    sinon.assert.notCalled(human.reads);
    sinon.assert.notCalled(human.writes);
    const machine = ownerFixture('run');
    await assert.rejects(machine.authorize(machine.request, 'legacy'), /authority_unavailable/);
    sinon.assert.notCalled(machine.reads);
    sinon.assert.notCalled(machine.writes);
    const ordinary = ownerFixture('run');
    ordinary.classifier.returns('legacy');
    await assert.rejects(ordinary.authorize(ordinary.request, 'private'), /authority_unavailable/);
    await assert.rejects(ordinary.authority.authorize(ordinary.request, undefined as unknown as 'private'), /authority_unavailable/);
    sinon.assert.notCalled(ordinary.reads);
    sinon.assert.notCalled(ordinary.writes);
  });
});
