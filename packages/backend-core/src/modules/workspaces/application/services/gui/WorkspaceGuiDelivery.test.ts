import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { HumanAuthorizationSession } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { UserAppService } from '../../../../user/application/services/UserAppService.js';
import { HumanAuthorizationSessionLookupImpl } from '../../../../auth/infrastructure/services/HumanAuthorizationSessionLookupImpl.js';
import type { ToolExecutionContext } from '../../../../../core/domain/models/tools/ToolExecutionContext.js';
import { RunRecoveryRequiredError } from '../../../../../core/domain/errors/RunRecoveryRequiredError.js';
import { WorkspaceGuiToolService } from '../../../../../core/infrastructure/ai/tools/implementations/workspace-gui/WorkspaceGuiToolService.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceGuiBinding, WorkspaceGuiControl } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiControlRepository } from '../../../domain/ports/repositories/WorkspaceGuiControlRepository.js';
import type { WorkspaceCommandJournalState } from '../../../../../shared/runtime/workspaces/readWorkspaceCommandJournal.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import { ToolInvocationCoordinator } from '../../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { LocalSocketInvocationRouter } from '../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { WebsocketRunnerAgentCommand } from '../../../../../infrastructure/websockets/commands/runner/WebsocketRunnerAgentCommand.js';
import type { WebSocketHandlerContext } from '../../../../../infrastructure/websockets/base/contexts/WebsocketHandlerContext.js';
import type { SocketWrapper } from '../../../../../shared/types/SocketWrapper.js';
import { WorkspaceRunAppServiceImpl } from '../WorkspaceRunAppServiceImpl.js';
import { RoutedWorkspaceGuiTerminalReceiptReader } from '../../../infrastructure/runners/RoutedWorkspaceGuiTerminalReceiptReader.js';
import { WorkspaceGuiControlService } from './WorkspaceGuiControlService.js';
import { WorkspaceGuiInputDispatcher } from './WorkspaceGuiInputDispatcher.js';
import { WorkspaceCommandRecoveryService } from '../WorkspaceCommandRecoveryService.js';

const binding: WorkspaceGuiBinding = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 3 };
const human = { kind: 'human' as const, sessionId: 'human-tab' };
const automation = { kind: 'run' as const, runId: binding.parentRunId };
const humanSession: HumanAuthorizationSession = {
  userId: binding.userId, sessionId: 'verified-human-session',
  authSessionVersion: 2, accessExpiresAt: Date.now() + 3_600_000
};

class Controls implements WorkspaceGuiControlRepository {
  state: WorkspaceGuiControl | null = null;
  afterCommit = (_expected: WorkspaceGuiControl | null, _next: WorkspaceGuiControl) => { };

  async find() { return structuredClone(this.state); }

  async compareAndSwap(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl) {
    if (JSON.stringify(expected) !== JSON.stringify(this.state)) return false;
    this.state = structuredClone(next);
    this.afterCommit(expected, next);
    return true;
  }
}

/** Actual control/reader/router/response-handler composition with controlled original-journal fixtures. */
async function fixture(status = 'completed') {
  const coordinator = new ToolInvocationCoordinator(), router = new LocalSocketInvocationRouter(coordinator, 'workspace-runner', {
    async beginActivity(scope) {
      assert.equal(scope.workspaceId, binding.workspaceId);
      if (repository.state?.controller.kind === 'human') throw Error('control_conflict');
      return true;
    },
    async settleActivity(scope) { assert.equal(scope.workspaceId, binding.workspaceId); },
    async authorize(request) { await controls.inspect(request.binding, undefined, request.actor.kind === 'human' ? request.actor.session : undefined); }
  });
  const workspace: WorkspaceRun = {
    id: binding.workspaceId, userId: binding.userId, parentRunId: binding.parentRunId,
    generation: binding.generation, conversationId: 'conversation', status: 'running', durable: true, gui: true,
    runnerImage: 'fixed', runnerProvider: 'docker', createdAt: new Date()
  };
  const parent = { status: 'running', conversationId: 'conversation' };
  const authority = { check: async () => { } };
  const workspaces = {
    requireActiveRun: async (id: string, userId: string, parentRunId?: string) => {
      await authority.check();
      assert.equal(id, workspace.id);
      assert.equal(userId, workspace.userId);
      assert.equal(parentRunId, workspace.parentRunId);
      if (workspace.status !== 'running') throw new Error('Workspace is no longer active');
      return { ...workspace };
    }
  };
  const runs = { getRunState: async () => ({ ...parent }) };
  const proofFixture = {
    advertise: undefined as unknown, attest: undefined as ((id: string, requestHash: string) => unknown) | undefined,
  };
  const original = {
    state: undefined as WorkspaceCommandJournalState | undefined, status, payload: { original: 'journal-result' } as unknown,
    inputSuccess: true, directFailure: false, onStatus: () => { }, statusGate: undefined as Promise<void> | undefined,
    deliveryGate: undefined as Promise<void> | undefined
  };
  const observations = { inputs: [] as Array<{ id: string; action: string; payload: unknown }>, lookups: 0, waitingLookups: 0 };
  const handler = new WebsocketRunnerAgentCommand(coordinator, sinon.createStubInstance(WorkspaceRunAppServiceImpl));
  const socket: SocketWrapper = {
    route: 'runner', runId: binding.workspaceId, userId: binding.userId,
    connectionId: 'authenticated-connection', workspacePrivateGui: true, workspaceGeneration: binding.generation, workspaceParentRunId: binding.parentRunId,
    assertAuthorized: async () => { }, on() { }, close() { }, send(raw) {
      const request = JSON.parse(raw) as { id: string; action: string; payload: unknown };
      if (request.action === 'command_status') {
        observations.lookups++;
        if ((request.payload as { waitForGuiReceipt?: boolean }).waitForGuiReceipt === true) observations.waitingLookups++;
        original.onStatus();
        void (async () => {
          await original.statusGate;
          await handler.execute({
            socket, message: {
              data: {
                id: request.id, action: request.action, success: true,
                wheelJournal: proofFixture.advertise,
                payload: { ...structuredClone(original.state ?? { status: 'not_found' }), ...(proofFixture.advertise ? { supportsGuiReceiptWait: true } : {}) }
              }
            }
          } as WebSocketHandlerContext);
        })();
        return;
      }
      observations.inputs.push(request);
      const requestHash = workspaceCommandHash(request.action, request.payload);
      original.state = {
        status: original.status, requestHash,
        ...(original.status === 'completed' ? {
          response: {
            id: request.id, action: request.action,
            success: original.inputSuccess, payload: structuredClone(original.payload),
            ...(original.inputSuccess ? {} : { error: 'Original input failed' })
          }
        } : {})
      };
      const deliver = () => handler.execute({
        socket, message: {
          data: {
            id: request.id, action: request.action,
            wheelJournal: proofFixture.attest?.(request.id, requestHash),
            success: !original.directFailure, ...(original.directFailure ? { error: 'delivery uncertainty' }
              : { payload: proofFixture.attest ? structuredClone(original.payload) : { forged: 'This direct result cannot release GUI authority' } })
          }
        }
      } as WebSocketHandlerContext);
      if (original.deliveryGate) void original.deliveryGate.then(deliver);
      else void deliver();
    }
  };
  await router.register(binding.workspaceId, socket);
  const receipts = new RoutedWorkspaceGuiTerminalReceiptReader(workspaces, runs, router);
  const account: NonNullable<Awaited<ReturnType<UserAppService['findByUserId']>>> = {
    id: binding.userId,
    status: 'active', role: 'user', type: 'user', authSessionVersion: 2, createdAt: new Date(), updatedAt: new Date()
  };
  const sessionState = { active: true };
  const humanSessions = new HumanAuthorizationSessionLookupImpl({ findByUserId: async () => ({ ...account }) },
    { validateActive: async () => sessionState.active });
  const repository = new Controls(), controls = new WorkspaceGuiControlService(workspaces, runs, repository, receipts, humanSessions);
  const dispatcher = new WorkspaceGuiInputDispatcher(controls, router, receipts);

  return { dispatcher, controls, repository, workspace, parent, proofFixture, original, observations, socket, router, authority, account, sessionState, receipts, humanSessions };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function runInput() {
  return {
    providerToolCallId: 'call-original', action: 'gui_type' as const,
    payload: { text: 'approved original input' }, timeoutMs: 1000
  };
}

function composeExistingConsumers(test: Awaited<ReturnType<typeof fixture>>) {
  const workspaces = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
  workspaces.requireActiveRun.callsFake(async () => ({ ...test.workspace }));
  const tools = new WorkspaceGuiToolService(workspaces, sinon.createStubInstance(ConfigService), test.router,
    { info() { }, debug() { }, warn() { }, error() { } }, test.dispatcher);
  const recovery = new WorkspaceCommandRecoveryService({ findById: async () => ({ ...test.workspace }) }, test.router, () => test.dispatcher);
  const context = {
    userId: binding.userId, runId: binding.parentRunId, execution: { durable: true },
    invocation: { providerToolCallId: 'call-original', functionName: 'workspace_gui_type' }
  } as ToolExecutionContext;
  const recoveryInput = {
    userId: binding.userId, parentRunId: binding.parentRunId, providerToolCallId: 'call-original',
    toolName: 'workspace_gui_type', argumentsJson: JSON.stringify({ runId: binding.workspaceId, text: runInput().payload.text })
  };

  return { tools, recovery, context, recoveryInput };
}

describe('Concrete Workspace GUI original-journal delivery', () => {

  afterEach(() => sinon.restore());

  it('requests a wheel receipt wait only after a verified status from the same workspace generation', async () => {
    const test = await fixture(), commandId = 'wheel-claim', requestHash = workspaceCommandHash('gui_scroll', { x: 3 });
    const input = { commandId, requestHash, action: 'gui_scroll' };
    const response = { id: commandId, action: input.action, success: true };
    test.original.state = { status: 'completed', requestHash, response: { ...response, id: 'another' }, supportsGuiReceiptWait: true };
    assert.equal(await test.receipts.findOriginalTerminalReceipt(binding, input, undefined, 'once'), null);
    assert.equal(test.receipts.supportsGuiReceiptWait(binding), false);
    test.original.state = { status: 'completed', requestHash, response, supportsGuiReceiptWait: true };
    assert.deepEqual((await test.receipts.findOriginalTerminalReceipt(binding, input, undefined, 'once'))?.response, response);
    assert.equal(test.observations.waitingLookups, 1);
    assert.deepEqual((await test.receipts.findOriginalTerminalReceipt(binding, input))?.response, response);
    assert.equal(test.observations.waitingLookups, 2);
    assert.equal(test.receipts.supportsGuiReceiptWait({ ...binding, generation: binding.generation + 1 }), false);
    test.original.state = { status: 'completed', requestHash, response };
    assert.deepEqual((await test.receipts.findOriginalTerminalReceipt(binding, input, undefined, 'once'))?.response, response);
    assert.equal(test.observations.waitingLookups, 3);
    assert.equal(test.receipts.supportsGuiReceiptWait(binding), false);
    assert.equal(test.observations.inputs.length, 0);
  });
  it('keeps an unconfirmed wheel pending when the first capability reply races a journal sync', async () => {
    const test = await fixture();
    const input = { commandId: 'wheel-before-sync', requestHash: workspaceCommandHash('gui_scroll', { x: 5 }), action: 'gui_scroll' };
    test.original.state = {
      status: 'completed', requestHash: input.requestHash, supportsGuiReceiptWait: true,
      response: { id: input.commandId, action: input.action, success: true }
    };
    test.original.onStatus = () => {
      if (test.observations.waitingLookups) test.original.state = { status: 'running', requestHash: input.requestHash };
    };
    assert.equal(await test.receipts.findOriginalTerminalReceipt(binding, input, undefined, 'once'), null);
    assert.equal(test.observations.waitingLookups, 1);
    assert.equal(test.observations.inputs.length, 0);
  });
  it('reads a typed file activity only from its exact source-bound terminal journal without dispatching it', async () => {
    const test = await fixture();
    const action = 'write_file', commandId = workspaceCommandId(binding.parentRunId, 'original-file', action);
    const requestHash = workspaceCommandHash(action, { filePath: 'note.txt', content: 'reviewed' });
    const response = { id: commandId, action, success: true, payload: { written: true } };
    test.original.state = { status: 'completed', requestHash, response };
    const receipt = await test.receipts.findOriginalTerminalReceipt(binding, { commandId, action, requestHash });
    assert.deepEqual(receipt, { binding, commandId, requestHash, status: 'completed', response });
    test.original.state = { status: 'completed', requestHash, response: { ...response, action: 'gui_type' } };
    assert.equal(await test.receipts.findOriginalTerminalReceipt(binding, { commandId, action, requestHash }), null);
    assert.equal(test.observations.inputs.length, 0);
    assert.equal(test.observations.lookups, 2);
  });
  it('releases the next input from the verified original journal while a delivery acknowledgement is delayed', async () => {
    const test = await fixture(), delivery = deferred();
    const current = await test.controls.claim(binding, human);
    const held = await test.controls.admit(binding, human, current.revision, { operationId: 'hover', action: 'gui_move', payload: { x: 1, y: 2 } });
    const pending = held.pendingInput!;
    test.original.state = {
      status: 'completed', requestHash: pending.requestHash,
      response: { id: pending.commandId, action: 'gui_move', success: true }
    };
    try {
      const result = await test.controls.reconcileWithReceipt(binding, held.revision, undefined, humanSession, delivery.promise);
      assert.equal(result.control.pendingInput, undefined);
      assert.equal(result.receipt.commandId, pending.commandId);
      assert.equal(test.observations.lookups, 1);
    } finally { delivery.resolve(); }
  });
  describe('private signed wheel deliveries', () => {
    async function prepared() {
      const test = await fixture(), claimed = await test.controls.claim(binding, human);
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const connectionId = test.socket.connectionId!;
      test.proofFixture.advertise = { version: 1, connectionId, publicKey: publicKey.export({ format: 'jwk' }).x };
      const attest = (id: string, hash: string, workspace = binding.workspaceId, generation = binding.generation,
        connection = connectionId) => ({
          version: 1, connectionId: connection, requestHash: hash,
          signature: sign(null, Buffer.from(JSON.stringify(['gaia.wheel-journal.v1', workspace, generation, connection,
            id, hash, 'gui_scroll', true, 0])), privateKey).toString('base64url'),
        });
      test.proofFixture.attest = attest;
      test.original.payload = { exitCode: 0 };
      const send = (revision: number, operationId: string, abortSignal?: AbortSignal) => test.dispatcher.dispatchForHuman(binding, human.sessionId,
        revision, { operationId, action: 'gui_scroll', payload: { x: 5, y: 10, scroll_y: 1 }, timeoutMs: 1500, abortSignal }, humanSession, 'view');
      const first = await send(claimed.revision, 'discover');
      assert.equal(first.success, true);
      assert.ok(test.observations.lookups > 0);

      return { ...test, attest, send, revision: first.controlRevision!, before: test.observations.lookups };
    }

    it('invalidates the local private identity on socket replacement and unregistration', async () => {
      const test = await fixture(), id = test.socket.connectionId!;
      assert.equal(await test.router.hasCurrentPrivateGuiConnection(binding.workspaceId, id), true);
      const next = { ...test.socket, connectionId: 'replacement' };
      await test.router.register(binding.workspaceId, next);
      assert.equal(await test.router.hasCurrentPrivateGuiConnection(binding.workspaceId, id), false);
      assert.equal(await test.router.hasCurrentPrivateGuiConnection(binding.workspaceId, next.connectionId), true);
      await test.router.unregister(binding.workspaceId, next);
      assert.equal(await test.router.hasCurrentPrivateGuiConnection(binding.workspaceId, next.connectionId), false);
    });

    it('releases from the original signed durable wheel without an extra journal probe or a duplicate send', async () => {
      const test = await prepared();
      const result = await test.send(test.revision, 'next-wheel');
      assert.equal(result.success, true);
      assert.deepEqual(result.payload, { exitCode: 0 });
      assert.equal(result.controlRevision, test.revision + 2);
      assert.equal(test.observations.lookups, test.before);
      assert.equal(test.observations.inputs.length, 2);
      assert.ok(!test.repository.state?.pendingInput);
    });

    it('emits only opaque correlation tags, stages and local timing when a wheel diagnostics subscriber is present', async () => {
      const test = await prepared(), wheel = channel('gaia.workspace.wheel-receipt');
      const events: unknown[] = [];
      const collect = (event: unknown) => { events.push(event); };
      wheel.subscribe(collect);
      try {
        await test.send(test.revision, 'trace-wheel');
      } finally { wheel.unsubscribe(collect); }
      const tag = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24);
      const commandTag = tag(test.observations.inputs.at(-1)!.id), workspaceTag = tag(binding.workspaceId);
      const stages: string[] = [];
      for (const event of events) {
        assert.ok(event !== null && typeof event === 'object');
        assert.deepEqual(Object.keys(event).sort(), ['commandTag', 'elapsedMs', 'stage', 'workspaceTag']);
        assert.ok('workspaceTag' in event && event.workspaceTag === workspaceTag);
        assert.ok('commandTag' in event && event.commandTag === commandTag);
        assert.ok('elapsedMs' in event && typeof event.elapsedMs === 'number' && event.elapsedMs >= 0);
        assert.ok('stage' in event && typeof event.stage === 'string');
        stages.push(event.stage);
      }
      assert.deepEqual(stages, ['read-started', 'wait-started', 'original-arrived', 'signature-valid',
        'connection-current', 'original-selected', 'consumed']);
    });

    async function delayedWheel(options?: { beforeSend?(test: Awaited<ReturnType<typeof prepared>>): void; signal?: AbortSignal }) {
      const test = await prepared(), proof = deferred(), journal = deferred(), journalStarted = deferred();
      options?.beforeSend?.(test);
      test.original.deliveryGate = proof.promise;
      test.original.statusGate = journal.promise;
      test.original.onStatus = journalStarted.resolve;
      let releases = 0;
      test.repository.afterCommit = (old, next) => { if (old?.pendingInput && !next.pendingInput) releases++; };
      const sent = test.send(test.revision, 'wheel-after-timeout', options?.signal);
      await journalStarted.promise;

      return { test, proof, journal, sent, releases: () => releases };
    }

    it('releases a late signed wheel once while the protected journal lookup is still pending', async () => {
      const { test, proof, journal, sent, releases } = await delayedWheel();
      try {
        proof.resolve();
        // All authorities, the source check and CAS are in memory; the journal stays physically gated.
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(releases(), 1, 'the original verified wheel should not wait for a delayed status response');
      } finally {
        journal.resolve();
        await sent;
      }
      assert.equal(releases(), 1);
      assert.equal(test.observations.inputs.length, 2); // Discovery wheel plus this wheel.
      assert.equal(test.observations.lookups, test.before + 1);
    });

    it('uses the available journal result once when the original signed wheel is still in flight', async () => {
      const { test, proof, journal, sent, releases } = await delayedWheel();
      try {
        journal.resolve();
        const result = await sent;
        assert.equal(result.success, true);
        assert.equal(releases(), 1);
      } finally { proof.resolve(); }
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(releases(), 1);
      assert.equal(test.observations.inputs.length, 2);
    });

    it('keeps a stale late proof pending until the original protected journal responds', async () => {
      const { test, proof, journal, sent, releases } = await delayedWheel({
        beforeSend: test => { sinon.stub(test.router, 'hasCurrentPrivateGuiConnection').resolves(false); },
      });
      try {
        proof.resolve();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(releases(), 0);
      } finally { journal.resolve(); }
      const result = await sent;
      assert.equal(result.success, true);
      assert.equal(releases(), 1);
      assert.equal(test.observations.inputs.length, 2);
    });

    it('reports the protected original failure when no late signature can confirm a successful wheel', async () => {
      const { test, proof, journal, sent, releases } = await delayedWheel({
        beforeSend: test => {
          test.original.inputSuccess = false;
          test.proofFixture.attest = undefined;
        },
      });
      try {
        proof.resolve();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(releases(), 0);
      } finally { journal.resolve(); }
      const result = await sent;
      assert.equal(result.success, false);
      assert.equal(result.error, 'Original input failed');
      assert.equal(releases(), 1);
      assert.equal(test.observations.inputs.length, 2);
    });

    it('refuses a late verified wheel when the human session was revoked during the lookup', async () => {
      const { test, proof, journal, sent, releases } = await delayedWheel();
      try {
        test.sessionState.active = false;
        const refused = assert.rejects(sent, /session is no longer active/);
        proof.resolve();
        await refused;
      } finally { journal.resolve(); }
      assert.equal(releases(), 0);
      assert.ok(test.repository.state?.pendingInput);
      assert.equal(test.observations.inputs.length, 2);
    });

    it('stops the late wheel lookup and leaves the admitted input held when the request is aborted', async () => {
      const abort = new AbortController();
      const { test, proof, journal, sent, releases } = await delayedWheel({ signal: abort.signal });
      try {
        const refused = assert.rejects(sent, /review ended/);
        abort.abort(new Error('review ended'));
        await refused;
      } finally {
        proof.resolve();
        journal.resolve();
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(releases(), 0);
      assert.ok(test.repository.state?.pendingInput);
      assert.equal(test.observations.inputs.length, 2);
    });

    for (const failure of ['unsigned', 'wrong ID', 'wrong hash', 'wrong workspace', 'wrong generation',
      'different physical connection', 'invalid signature', 'unrecognized body', 'revoked socket registration'] as const) {
      it(`reads the protected original without replay when the proof has ${failure}`, async () => {
        const test = await prepared();
        test.proofFixture.attest = (id, hash) => {
          switch (failure) {
            case 'unsigned': return undefined;
            case 'wrong ID': return test.attest('0'.repeat(64), hash);
            case 'wrong hash': return test.attest(id, '0'.repeat(64));
            case 'wrong workspace': return test.attest(id, hash, 'different-workspace');
            case 'wrong generation': return test.attest(id, hash, binding.workspaceId, binding.generation + 1);
            case 'different physical connection': return test.attest(id, hash, binding.workspaceId, binding.generation, 'other-connection');
            case 'invalid signature': return { ...test.attest(id, hash), signature: 'x'.repeat(86) };
            default: return test.attest(id, hash);
          }
        };
        if (failure === 'unrecognized body') test.original.payload = { exitCode: 0, other: 'preserve' };
        if (failure === 'revoked socket registration') sinon.stub(test.router, 'hasCurrentPrivateGuiConnection').resolves(false);
        const result = await test.send(test.revision, 'next-wheel');
        assert.deepEqual(result.payload, test.original.payload);
        assert.equal(test.observations.lookups, test.before + 1);
        assert.equal(test.observations.inputs.length, 2);
      });
    }

    it('requires a current owner after proof verification and retains the original hold on revocation', async () => {
      const test = await prepared();
      sinon.stub(test.router, 'hasCurrentPrivateGuiConnection').callsFake(async () => {
        test.sessionState.active = false;
        return true;
      });
      await assert.rejects(test.send(test.revision, 'revoked-wheel'));
      assert.equal(test.observations.lookups, test.before);
      assert.ok(test.repository.state?.pendingInput);
      assert.equal(test.observations.inputs.length, 2);
    });
  });

  describe('live human wheel release', () => {
    async function heldWheel() {
      const test = await fixture(), claimed = await test.controls.claim(binding, human);
      const held = await test.controls.admit(binding, human, claimed.revision,
        { operationId: 'wheel', action: 'gui_scroll', payload: { x: 5, y: 10, scroll_y: 1 } });
      const input = held.pendingInput!;
      const terminal = {
        status: 'completed', requestHash: input.requestHash,
        response: { id: input.commandId, action: input.action, success: true }
      };
      test.original.state = terminal;

      return { ...test, held, terminal };
    }

    it('performs one complete workspace check at journal send, receipt consumption and committed publication', async () => {
      const test = await heldWheel(), checks: string[] = [];
      test.authority.check = async () => { checks.push('workspace'); };
      test.original.onStatus = () => { checks.push('journal'); };
      test.repository.afterCommit = () => { checks.push('commit'); };
      const release = await test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, Promise.resolve());
      assert.deepEqual(checks, ['workspace', 'journal', 'workspace', 'commit', 'workspace']);
      assert.deepEqual(release.receipt.response, test.terminal.response);
      assert.equal(release.control.revision, test.held.revision + 1);
      assert.equal(test.observations.inputs.length, 0);
    });

    for (const boundary of ['control read', 'first use sync', 'journal result', 'delivery barrier', 'committed release'] as const) {
      for (const scope of ['session', 'workspace'] as const) {
        it(`honors ${scope} revocation at the ${boundary} boundary without replay`, async () => {
          const test = await heldWheel(), delivered = deferred(), lookedUp = deferred();
          const revoke = () => {
            if (scope === 'session') test.sessionState.active = false;
            else test.parent.status = 'completed';
          };
          if (boundary === 'control read') {
            sinon.stub(test.repository, 'find').callsFake(async () => {
              revoke();
              return structuredClone(test.held);
            });
          } else if (boundary === 'first use sync') {
            test.original.state = { ...test.terminal, supportsGuiReceiptWait: true };
            test.original.onStatus = revoke;
          } else if (boundary === 'journal result') {
            test.original.onStatus = revoke;
          } else if (boundary === 'delivery barrier') {
            test.original.state = { status: 'not_found' };
            test.original.onStatus = lookedUp.resolve;
          } else {
            test.repository.afterCommit = revoke;
          }
          const attempt = test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, delivered.promise);
          const denied = assert.rejects(attempt, scope === 'session' ? /session is no longer active/ : /authority_unavailable/);
          if (boundary === 'delivery barrier') {
            await lookedUp.promise;
            await new Promise<void>(resolve => setImmediate(resolve));
            test.original.state = test.terminal;
            revoke();
          }
          delivered.resolve();
          await denied;
          if (boundary === 'committed release') {
            assert.equal(test.repository.state?.pendingInput, undefined);
            assert.equal(test.repository.state?.revision, test.held.revision + 1);
          } else {
            assert.deepEqual(test.repository.state, test.held);
          }
          assert.equal(test.observations.lookups, boundary === 'control read' ? 0 : 1);
          assert.equal(test.observations.waitingLookups, 0);
          assert.equal(test.observations.inputs.length, 0);
        });
      }
    }

    it('validates the full persisted hold before a journal lookup and refuses a revoked caller even on a malformed row', async () => {
      const test = await heldWheel();
      test.repository.state = { ...test.held, pendingInput: { ...test.held.pendingInput!, epoch: test.held.epoch + 1 } };
      await assert.rejects(test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, Promise.resolve()),
        /invalid_control/);
      test.sessionState.active = false;
      await assert.rejects(test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, Promise.resolve()),
        /session is no longer active/);
      assert.equal(test.observations.lookups, 0);
      assert.equal(test.repository.state?.pendingInput?.epoch, test.held.epoch + 1);
    });

    it('rechecks the parent after the asynchronous session check before sending the journal request', async () => {
      const test = await heldWheel(), validate = test.humanSessions.requireActive.bind(test.humanSessions);
      sinon.stub(test.humanSessions, 'requireActive').callsFake(async session => {
        await validate(session);
        test.parent.status = 'completed';
      });
      await assert.rejects(test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, Promise.resolve()),
        /authority_unavailable/);
      assert.equal(test.observations.lookups, 0);
      assert.deepEqual(test.repository.state, test.held);
    });

    it('refuses a raced control revision and keeps an original failed wheel distinguishable from success', async () => {
      const test = await heldWheel();
      sinon.stub(test.repository, 'compareAndSwap').resolves(false);
      await assert.rejects(test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, Promise.resolve()),
        /control_conflict/);
      assert.deepEqual(test.repository.state, test.held);
      sinon.restore();
      test.original.state = { ...test.terminal, response: { ...test.terminal.response, success: false } };
      const result = await test.controls.reconcileWithReceipt(binding, test.held.revision, undefined, humanSession, Promise.resolve());
      assert.equal(result.receipt.response.success, false);
      assert.equal(result.control.pendingInput, undefined);
      assert.equal(test.observations.inputs.length, 0);
    });
  });

  it('routes the existing AI tool and its later Run recovery through the same original authority and journal identity', async () => {
    const test = await fixture(), app = composeExistingConsumers(test);
    assert.deepEqual(await app.tools.type(binding.workspaceId, runInput().payload.text, app.context), { original: 'journal-result' });
    const handoff = await test.controls.handoff(binding, test.repository.state!.revision, human);
    const newer = await test.controls.admit(binding, human, handoff.revision,
      { operationId: 'newer-human-input', action: 'gui_click', payload: { x: 10, y: 20 } });
    assert.deepEqual(await app.recovery.reconcile(app.recoveryInput),
      { status: 'completed', executionStatus: 'succeeded', output: { original: 'journal-result' } });
    assert.deepEqual(test.repository.state, newer);
    assert.equal(test.observations.inputs.length, 1);
    assert.equal(test.observations.inputs[0].id, workspaceCommandId(binding.parentRunId, 'call-original', 'gui_type'));
  });

  it('keeps interrupted AI input held through actual Run recovery until its exact terminal journal receipt arrives', async () => {
    const test = await fixture('outcome_unknown'), app = composeExistingConsumers(test);
    await assert.rejects(app.tools.type(binding.workspaceId, runInput().payload.text, app.context), RunRecoveryRequiredError);
    const held = structuredClone(test.repository.state), pending = held!.pendingInput!;
    assert.deepEqual(await app.recovery.reconcile(app.recoveryInput), { status: 'unknown' });
    await assert.rejects(test.controls.handoff(binding, held!.revision, human), /input_unresolved/);
    assert.deepEqual(test.repository.state, held);
    assert.equal(test.observations.inputs.length, 1);
    test.original.state = {
      status: 'completed', requestHash: pending.requestHash,
      response: { id: pending.commandId, action: pending.action, success: true, payload: { original: 'recovered' } }
    };
    assert.deepEqual(await app.recovery.reconcile(app.recoveryInput),
      { status: 'completed', executionStatus: 'succeeded', output: { original: 'recovered' } });
    assert.equal(test.repository.state?.pendingInput, undefined);
    assert.equal(test.observations.inputs.length, 1);
  });

  for (const actor of ['run', 'human'] as const) {
    it(`refuses pre-aborted ${actor} input without admission, delivery or journal reads`, async () => {
      const test = await fixture(), abort = new AbortController();
      const claimed = actor === 'human' ? await test.controls.claim(binding, human) : null;
      abort.abort(new Error('caller cancelled'));
      const result = actor === 'run'
        ? test.dispatcher.dispatchForRun(binding, { ...runInput(), abortSignal: abort.signal })
        : test.dispatcher.dispatchForHuman(binding, human.sessionId, claimed!.revision,
          { ...runInput(), operationId: 'human-one', abortSignal: abort.signal }, humanSession, 'test-view');
      await assert.rejects(result, /caller cancelled/);
      assert.deepEqual(test.repository.state, claimed);
      assert.equal(test.observations.inputs.length, 0);
      assert.equal(test.observations.lookups, 0);
    });

    it(`refuses ${actor} admission when cancelled during controller acquisition`, async () => {
      const test = await fixture(), abort = new AbortController(), entered = deferred(), release = deferred();
      const claimed = actor === 'human' ? await test.controls.claim(binding, human) : null;
      sinon.stub(test.repository, 'find').callsFake(async () => {
        entered.resolve();
        await release.promise;
        return structuredClone(claimed);
      });
      const result = actor === 'run'
        ? test.dispatcher.dispatchForRun(binding, { ...runInput(), abortSignal: abort.signal })
        : test.dispatcher.dispatchForHuman(binding, human.sessionId, claimed!.revision,
          { ...runInput(), operationId: 'human-one', abortSignal: abort.signal }, humanSession, 'test-view');
      const rejected = assert.rejects(result, /caller cancelled/);
      await entered.promise;
      abort.abort(new Error('caller cancelled'));
      release.resolve();
      await rejected;
      assert.deepEqual(test.repository.state, claimed);
      assert.equal(test.observations.inputs.length, 0);
      assert.equal(test.observations.lookups, 0);
    });

    it(`refuses ${actor} admission when cancellation arrives during the final authority check before CAS`, async () => {
      const test = await fixture(), abort = new AbortController(), entered = deferred(), release = deferred();
      const claimed = await test.controls.claim(binding, actor === 'run' ? automation : human);
      let checks = 0;
      // Human admission reads control before its pre-CAS authorization; Run admission also authorizes the initial read.
      const preCommitCheck = actor === 'human' ? 1 : 2;
      test.authority.check = async () => {
        if (++checks === preCommitCheck) {
          entered.resolve();
          await release.promise;
        }
      };
      const result = actor === 'run'
        ? test.controls.admitForRun(binding, claimed.revision, runInput(), abort.signal)
        : test.controls.admit(binding, human, claimed.revision, { ...runInput(), operationId: 'human-one' }, abort.signal);
      const rejected = assert.rejects(result, /caller cancelled/);
      await entered.promise;
      abort.abort(new Error('caller cancelled'));
      release.resolve();
      await rejected;
      assert.deepEqual(test.repository.state, claimed);
      assert.equal(test.observations.inputs.length, 0);
      assert.equal(test.observations.lookups, 0);
    });
  }

  it('retains admission committed before cancellation even when no socket input has been submitted', async () => {
    const test = await fixture(), abort = new AbortController();
    test.repository.afterCommit = (_expected, next) => { if (next.pendingInput) abort.abort(new Error('caller cancelled')); };
    await assert.rejects(test.dispatcher.dispatchForRun(binding, { ...runInput(), abortSignal: abort.signal }), /caller cancelled/);
    const held = structuredClone(test.repository.state);
    assert(held?.pendingInput);
    assert.equal(test.observations.inputs.length, 0);
    assert.equal(test.observations.lookups, 0);
    await assert.rejects(test.dispatcher.dispatchForRun(binding, runInput()), /input_unresolved/);
    await assert.rejects(test.controls.handoff(binding, held.revision, human), /input_unresolved/);
    assert.deepEqual(test.repository.state, held);
    assert.equal(test.observations.inputs.length, 0);
  });

  for (const path of ['immediate', 'retry'] as const) {
    it(`retains pending input when only the caller cancels during ${path} original-receipt lookup`, async () => {
      const test = await fixture(path === 'retry' ? 'outcome_unknown' : 'completed'), input = runInput();
      if (path === 'retry') await assert.rejects(test.dispatcher.dispatchForRun(binding, input), /input_unresolved/);
      const abort = new AbortController(), entered = deferred(), release = deferred();
      test.original.onStatus = entered.resolve;
      test.original.statusGate = release.promise;
      const result = test.dispatcher.dispatchForRun(binding, { ...input, abortSignal: abort.signal });
      const rejected = assert.rejects(result, /caller cancelled/);
      await entered.promise;
      const held = structuredClone(test.repository.state), sent = test.observations.inputs[0];
      abort.abort(new Error('caller cancelled'));
      test.original.state = {
        status: 'completed', requestHash: workspaceCommandHash(sent.action, sent.payload),
        response: { id: sent.id, action: sent.action, success: true, payload: { original: 'terminal-after-cancel' } }
      };
      release.resolve();
      await rejected;
      assert.equal(test.parent.status, 'running');
      assert.deepEqual(test.repository.state, held);
      assert.equal(test.observations.inputs.length, 1);
      await assert.rejects(test.controls.handoff(binding, held!.revision, human), /input_unresolved/);
    });
  }

  it('refuses receipt release when cancellation arrives during final authority revalidation before CAS', async () => {
    const test = await fixture('outcome_unknown'), input = runInput();
    await assert.rejects(test.dispatcher.dispatchForRun(binding, input), /input_unresolved/);
    const held = structuredClone(test.repository.state), pending = held!.pendingInput!;
    test.original.state = {
      status: 'completed', requestHash: pending.requestHash,
      response: { id: pending.commandId, action: pending.action, success: true, payload: {} }
    };
    const abort = new AbortController(), entered = deferred(), release = deferred();
    let checks = 0;
    test.authority.check = async () => {
      if (++checks === 4) {
        entered.resolve();
        await release.promise;
      }
    };
    const result = test.controls.reconcileWithReceipt(binding, held!.revision, abort.signal);
    const rejected = assert.rejects(result, /caller cancelled/);
    await entered.promise;
    abort.abort(new Error('caller cancelled'));
    release.resolve();
    await rejected;
    assert.deepEqual(test.repository.state, held);
    assert.equal(test.parent.status, 'running');
  });

  it('returns the verified original result when cancellation races after the release CAS commits', async () => {
    const test = await fixture(), abort = new AbortController();
    test.repository.afterCommit = (expected, next) => {
      if (expected?.pendingInput && !next.pendingInput) abort.abort(new Error('caller cancelled after release'));
    };
    const result = await test.dispatcher.dispatchForRun(binding, { ...runInput(), abortSignal: abort.signal });
    assert(abort.signal.aborted);
    assert.deepEqual(result.payload, { original: 'journal-result' });
    assert.equal(test.repository.state?.pendingInput, undefined);
    assert.equal(test.observations.inputs.length, 1);
    const next = await test.controls.handoff(binding, test.repository.state!.revision, human);
    assert.equal(next.controller.kind, 'human');
  });

  it('observes a screenshot through original authenticated receipts without claiming interactive control', async () => {
    const test = await fixture();
    test.original.payload = { image: 'cGl4ZWxz' };
    const response = await test.dispatcher.observeForRun(binding,
      { ...runInput(), action: 'gui_screenshot', payload: {} });
    assert.deepEqual(response.payload, { image: 'cGl4ZWxz' });
    assert.equal(test.repository.state, null);
    assert.equal(test.observations.lookups, 1);
  });

  it('refuses Run observations and recovered screenshots during human control', async () => {
    const test = await fixture();
    const input = { ...runInput(), action: 'gui_screenshot' as const, payload: {} };
    await test.dispatcher.observeForRun(binding, input);
    await test.controls.claim(binding, human);
    await assert.rejects(test.dispatcher.observeForRun(binding, input), /control_conflict/);
    await assert.rejects(test.dispatcher.recoverForRun(binding, input), /control_conflict/);
    assert.equal(test.observations.lookups, 1);
  });

  it('cannot route an input through the observation-only method', async () => {
    const test = await fixture();
    await assert.rejects(test.dispatcher.observeForRun(binding, runInput() as never), /invalid_control/);
    assert.equal(test.observations.inputs.length, 0);
    assert.equal(test.repository.state, null);
  });

  it('recovers an older AI result without overwriting a newer human pending input', async () => {
    const test = await fixture(), input = runInput();
    await test.dispatcher.dispatchForRun(binding, input);
    const first = test.repository.state!;
    const handoff = await test.controls.handoff(binding, first.revision, human);
    const newer = await test.controls.admit(binding, human, handoff.revision,
      { operationId: 'new-human-input', action: 'gui_click', payload: { x: 10, y: 20 } });
    const response = await test.dispatcher.recoverForRun(binding, input);
    assert.deepEqual(response?.payload, { original: 'journal-result' });
    assert.deepEqual(test.repository.state, newer);
    assert.equal(test.observations.inputs.length, 1);
  });

  it('recovers only an original receipt for unknown pending AI input and never dispatches from recovery', async () => {
    const test = await fixture('outcome_unknown'), input = runInput();
    await assert.rejects(test.dispatcher.dispatchForRun(binding, input), /input_unresolved/);
    const pending = structuredClone(test.repository.state);
    assert.equal(await test.dispatcher.recoverForRun(binding, input), null);
    assert.deepEqual(test.repository.state, pending);
    assert.equal(test.observations.inputs.length, 1);
  });

  it('dispatches the existing AI recovery ID and returns only its authenticated original journal result', async () => {
    const test = await fixture(), input = runInput();
    const result = await test.dispatcher.dispatchForRun(binding, input);
    assert.equal(test.observations.inputs.length, 1);
    assert.equal(test.observations.inputs[0].id, workspaceCommandId(binding.parentRunId, input.providerToolCallId, input.action));
    assert.deepEqual(result.payload, { original: 'journal-result' });
    assert.equal(test.repository.state?.pendingInput, undefined);
    assert.equal(test.observations.lookups, 1);
  });

  it('ignores direct delivery failure when the exact original terminal journal receipt proves a failed input', async () => {
    const test = await fixture();
    test.original.directFailure = true;
    test.original.inputSuccess = false;
    const result = await test.dispatcher.dispatchForRun(binding, runInput());
    assert.equal(result.success, false);
    assert.equal(result.error, 'Original input failed');
    assert.equal(test.repository.state?.pendingInput, undefined);
    assert.equal(test.observations.inputs.length, 1);
  });

  for (const status of ['not_found', 'outcome_unknown']) {
    it(`retains ${status} input and retries only original receipt reads without another input effect`, async () => {
      const test = await fixture(status), input = runInput();
      await assert.rejects(test.dispatcher.dispatchForRun(binding, input), /input_unresolved/);
      const pending = structuredClone(test.repository.state);
      await assert.rejects(test.dispatcher.dispatchForRun(binding, input), /input_unresolved/);
      await assert.rejects(test.controls.handoff(binding, pending!.revision, human), /input_unresolved/);
      assert.deepEqual(test.repository.state, pending);
      assert.equal(test.observations.inputs.length, 1);
      const sent = test.observations.inputs[0];
      test.original.state = {
        status: 'completed', requestHash: workspaceCommandHash(sent.action, sent.payload),
        response: { id: sent.id, action: sent.action, success: true, payload: { original: 'finished-later' } }
      };
      assert.deepEqual((await test.dispatcher.dispatchForRun(binding, input)).payload, { original: 'finished-later' });
      assert.equal(test.observations.inputs.length, 1);
      assert.equal(test.repository.state?.pendingInput, undefined);
    });
  }

  for (const early of ['completed', 'running'] as const) {
    it(`overlaps a human journal read with delivery and waits for the original outcome (${early})`, async () => {
      const test = await fixture(early);
      const admitted = await test.controls.claim(binding, human);
      const delivery = deferred(), firstRead = deferred();
      const invoke = test.router.invoke.bind(test.router);
      sinon.stub(test.router, 'invoke').callsFake(async request => {
        const result = await invoke(request);
        if (request.action === 'command_status') firstRead.resolve();
        if (request.workspaceGuiDelivery) await delivery.promise;
        return result;
      });
      const input = { operationId: 'overlap', action: 'gui_click' as const, payload: { x: 5, y: 6 }, timeoutMs: 2000 };
      const result = test.dispatcher.dispatchForHuman(binding, human.sessionId, admitted.revision, input, humanSession, 'test-view');
      await firstRead.promise;
      assert(test.repository.state?.pendingInput);
      const command = test.observations.inputs[0]!;
      if (early === 'running') {
        test.original.state = {
          ...test.original.state!, status: 'completed', response: {
            id: command.id, action: input.action, success: true, payload: test.original.payload
          }
        };
      }
      delivery.resolve();
      assert.deepEqual((await result).payload, test.original.payload);
      assert.equal(test.observations.inputs.length, 1);
      assert.equal(test.observations.lookups, early === 'running' ? 2 : 1);
      assert.equal(test.repository.state?.pendingInput, undefined);
    });
  }

  it('never lets automation steal a human controller or send under an old handoff revision', async () => {
    const test = await fixture(), first = await test.controls.claim(binding, human);
    await assert.rejects(test.dispatcher.dispatchForRun(binding, runInput()), /control_conflict/);
    const runControl = await test.controls.handoff(binding, first.revision, automation);
    const returned = await test.controls.handoff(binding, runControl.revision, human);
    const input = { operationId: 'human-one', action: 'gui_click' as const, payload: { x: 5, y: 6 }, timeoutMs: 1000 };
    await assert.rejects(test.dispatcher.dispatchForHuman(binding, human.sessionId, first.revision, input, humanSession, 'test-view'), /control_conflict/);
    assert.equal(test.observations.inputs.length, 0);
    const result = await test.dispatcher.dispatchForHuman(binding, human.sessionId, returned.revision, input, humanSession, 'test-view');
    assert.deepEqual(result.payload, { original: 'journal-result' });
    assert.equal(test.observations.inputs.length, 1);
    assert.equal(test.observations.inputs[0].id, workspaceCommandId(binding.workspaceId,
      `${binding.generation}:${returned.epoch}:human:${human.sessionId}:${input.operationId}`, input.action));
  });

  it('refuses late Run cancellation during original receipt delivery and retains pending authority', async () => {
    const test = await fixture();
    test.original.onStatus = () => { test.parent.status = 'cancelled'; };
    await assert.rejects(test.dispatcher.dispatchForRun(binding, runInput()), /authority_unavailable/);
    assert(test.repository.state?.pendingInput);
    assert.equal(test.observations.inputs.length, 1);
  });

  it('refuses journal delivery from a different verified executor generation despite matching payload claims', async () => {
    const test = await fixture();
    Object.assign(test.socket, { workspaceGeneration: binding.generation + 1 });
    await assert.rejects(test.dispatcher.dispatchForRun(binding, runInput()), /input_unresolved/);
    assert(test.repository.state?.pendingInput);
    assert.equal(test.observations.inputs.length, 0);
    assert.equal(test.observations.lookups, 0);
  });

  it('captures the exact action payload before asynchronous control acquisition', async () => {
    const test = await fixture(), input = runInput();
    const result = test.dispatcher.dispatchForRun(binding, input);
    input.providerToolCallId = 'mutated-call';
    input.payload.text = 'mutated text';
    await result;
    assert.deepEqual(test.observations.inputs[0].payload, { text: 'approved original input' });
    assert.equal(test.observations.inputs[0].id, workspaceCommandId(binding.parentRunId, 'call-original', input.action));
  });
});
