import { workspaceGuiInvocation, WORKSPACE_GUI_DELIVERY_ACTION } from '../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import type { WorkspaceGuiDeliveryAuthorization, WorkspaceGuiDeliveryRequest } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import { createConfigService } from '../../config/config.js';
import { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { RedisConnection } from '../../shared/cache/redis/RedisClientManager.js';
import type { SocketWrapper } from '../../shared/types/SocketWrapper.js';
import { SocketAuthorizationError } from '../../shared/types/SocketAuthorizationError.js';
import { workspaceSocketResponseScope } from '../../shared/runtime/workspaces/workspaceSocketProvenance.js';
import { RedisClientManagerImpl } from '../cache/RedisClientManagerImpl.js';
import { RedisRoutedSocketInvocationRouter } from './RedisRoutedSocketInvocationRouter.js';

const expected = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 3 };
const source = { ...expected, connectionId: 'authenticated-connection' };
const profile = {
  deploymentMode: 'distributed' as const, processRole: 'worker' as const, instanceId: 'local',
  distributed: true, hostsApi: false, hostsWorkers: true
};
const logger = { info() { }, debug() { }, warn() { }, error() { } };

function createRouter(sendCommand: sinon.SinonStub, coordinator = new ToolInvocationCoordinator(), duplicate?: () => RedisConnection, guiAuthorization?: WorkspaceGuiDeliveryAuthorization) {
  const redis = sinon.createStubInstance(RedisClientManagerImpl);
  redis.getClient.returns({ sendCommand, duplicate } as unknown as RedisConnection);
  return new RedisRoutedSocketInvocationRouter('workspace-runner', coordinator, redis,
    profile, createConfigService({ nodeEnv: 'test' }), logger, undefined, undefined, guiAuthorization);
}

function request(replayOnReconnect = false) {
  return {
    targetId: 'workspace', action: 'command_status', payload: { commandId: 'original', requestHash: 'hash' },
    timeoutMs: 1000, idempotencyKey: 'lookup', workspaceExpectation: { ...expected }, replayOnReconnect
  };
}

function ownerSocket(): SocketWrapper {
  return {
    route: 'runner', runId: expected.workspaceId, userId: expected.userId, connectionId: source.connectionId,
    workspaceGeneration: expected.generation, workspaceParentRunId: expected.parentRunId,
    assertAuthorized: async () => { }, send() { }, on() { }, close() { }
  };
}

function installOwner(router: RedisRoutedSocketInvocationRouter, socket: SocketWrapper) {
  (Reflect.get(router, 'sockets') as Map<string, SocketWrapper>).set(expected.workspaceId, socket);
  (Reflect.get(router, 'owners') as Map<string, { instanceId: string; generation: number }>)
    .set(expected.workspaceId, { instanceId: 'local', generation: 2 });
}

function fields(args: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 6; index < args.length; index += 2) result[args[index]] = args[index + 1];
  return result;
}

/** Controlled Redis command edges exercise the owning router; no real Redis/cross-host qualification is claimed. */
describe('Workspace-bound Redis invocation', () => {

  afterEach(() => sinon.restore());

  it('checks the present registered private GUI connection across replicas, including replacement and old owners', async () => {
    const redis = sinon.stub(), router = createRouter(redis);
    for (const [owner, available] of [
      [{ instanceId: 'remote', generation: 4, privateGuiConnectionId: 'one' }, true],
      [{ instanceId: 'remote', generation: 5, privateGuiConnectionId: 'two' }, false],
      [{ instanceId: 'legacy', generation: 6 }, false],
      [null, false],
    ] as const) {
      redis.resolves(owner ? JSON.stringify(owner) : null);
      assert.equal(await router.hasCurrentPrivateGuiConnection(expected.workspaceId, 'one'), available);
      assert.equal(redis.lastCall.args[0][0], 'GET');
    }
  });

  it('creates cached reply provenance from the actual source socket after both credential checks', async () => {
    let stored: unknown;
    const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
      if (args[0] === 'GET' && args[1].includes(':owner:')) return JSON.stringify({ instanceId: 'local', generation: 2 });
      if (args[0] === 'EVAL') stored = JSON.parse(args[4]);
      return 'OK';
    });
    const coordinator = new ToolInvocationCoordinator(), router = createRouter(sendCommand, coordinator), socket = ownerSocket();
    const authorize = sinon.spy(async () => { });
    socket.assertAuthorized = authorize;
    socket.send = raw => coordinator.settle((JSON.parse(raw) as { id: string }).id, true,
      { status: 'completed', workspaceSource: { ...source, generation: 99 } }, workspaceSocketResponseScope('workspace-runner', socket));
    installOwner(router, socket);
    const result = await router.invoke(request());
    assert.deepEqual(result, { status: 'completed', workspaceSource: { ...source, generation: 99 } });
    assert.deepEqual((stored as { workspaceSource: unknown }).workspaceSource, source);
    sinon.assert.calledTwice(authorize);
  });

  for (const workspaceSource of [undefined, { ...source, generation: 4 }, { ...source, userId: 'other' },
    { ...source, workspaceId: 'other' }, { ...source, parentRunId: 'other' }, { ...source, connectionId: '' }]) {
    it(`refuses a protected cached reply without exact verified provenance (${JSON.stringify(workspaceSource)})`, async () => {
      const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
        if (args[0] === 'GET') return args[1].includes(':owner:')
          ? JSON.stringify({ instanceId: 'remote', generation: 2 })
          : JSON.stringify({ ok: true, result: { status: 'completed', workspaceSource: source }, workspaceSource });
        return 'OK';
      });
      const router = createRouter(sendCommand);
      await assert.rejects(router.invoke(request()), SocketAuthorizationError);
      assert.equal(sendCommand.getCalls().filter(call => call.args[0][0] === 'XADD').length, 1);
    });
  }

  for (const generation of [3, 4]) {
    it(`validates serialized expectations at the accepting owner (executor generation ${generation})`, async () => {
      let stored: { ok: boolean; workspaceSource?: unknown } | undefined;
      const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
        if (args[0] === 'GET') return JSON.stringify({ instanceId: 'local', generation: 2 });
        if (args[0] === 'EVAL') stored = JSON.parse(args[4]) as typeof stored;
        return 'OK';
      });
      const coordinator = new ToolInvocationCoordinator(), router = createRouter(sendCommand, coordinator), socket = ownerSocket();
      Object.assign(socket, { workspaceGeneration: generation });
      const send = sinon.spy((raw: string) => coordinator.settle((JSON.parse(raw) as { id: string }).id, true,
        { status: 'completed' }, workspaceSocketResponseScope('workspace-runner', socket)));
      socket.send = send;
      installOwner(router, socket);
      const handle = Reflect.get(router, 'handleRoutedRequest') as (input: Readonly<Record<string, string>>) => Promise<void>;
      await handle.call(router, {
        invocationId: 'lookup', requesterInstanceId: 'requester', targetId: 'workspace',
        ownerGeneration: '2', action: 'command_status', payload: JSON.stringify(request().payload), timeoutMs: '1000',
        workspaceExpectation: JSON.stringify(expected)
      });
      assert.equal(stored?.ok, generation === expected.generation);
      if (generation === expected.generation) {
        sinon.assert.calledOnce(send);
        assert.deepEqual(stored?.workspaceSource, source);
      } else sinon.assert.notCalled(send);
    });
  }

  it('preserves the exact executor expectation across routing-owner reconnects', async () => {
    const clock = sinon.useFakeTimers();
    let requestWrites = 0, ownerReads = 0, finishRead: (value: unknown) => void = () => { };
    const delivered: Array<Record<string, string>> = [];
    const reader = Object.assign(new EventEmitter(), {
      isOpen: false,
      async connect() { reader.isOpen = true; },
      sendCommand: async () => new Promise<unknown>(resolve => { finishRead = resolve; }),
      destroy() {
        reader.isOpen = false;
        finishRead(null);
      },
    });
    const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
      if (args[0] === 'GET' && args[1].includes(':owner:')) {
        return JSON.stringify({ instanceId: ++ownerReads === 1 ? 'remote-before' : 'remote-after', generation: ownerReads === 1 ? 1 : 2 });
      }
      if (args[0] === 'GET') return requestWrites < 2 ? null
        : JSON.stringify({ ok: true, result: 'original journal', workspaceSource: { ...source, connectionId: 'reconnected-authenticated-socket' } });
      if (args[0] === 'XADD' && args[1].includes(':requests:')) {
        delivered.push(fields(args));
        requestWrites++;
        if (requestWrites === 2) finishRead([['replies', [['1-0', ['invocationId', 'lookup']]]]]);
      }
      return 'OK';
    });
    const router = createRouter(sendCommand, new ToolInvocationCoordinator(), () => reader as unknown as RedisConnection);
    try {
      const result = router.invoke(request(true));
      await clock.tickAsync(110);
      assert.equal(await result, 'original journal');
      assert.equal(delivered.length, 2);
      for (const delivery of delivered) assert.deepEqual(JSON.parse(delivery.workspaceExpectation), expected);
      assert.equal(delivered[0].ownerGeneration, '1');
      assert.equal(delivered[1].ownerGeneration, '2');
      assert.equal(delivered[0].invocationId, delivered[1].invocationId);
    } finally { await router.stop(); }
  });
});


function guiDelivery(): WorkspaceGuiDeliveryRequest {
  return {
    binding: { ...expected }, commandId: 'original-gui', action: 'gui_type', payload: { text: 'original input' }, expectedEpoch: 2,
    actor: {
      version: 1, kind: 'human', viewId: 'view', operationId: 'operation', session: {
        userId: expected.userId, sessionId: 'verified-session', authSessionVersion: 1, accessExpiresAt: Date.now() + 60_000
      }
    }
  };
}

function guiFields(proof = guiDelivery()): Record<string, string> {
  const request = workspaceGuiInvocation(proof, { timeoutMs: 1000 });
  return {
    invocationId: proof.commandId, requesterInstanceId: 'requester', targetId: expected.workspaceId,
    ownerGeneration: '2', action: request.action, payload: JSON.stringify(request.payload), timeoutMs: '1000',
    replayOnReconnect: 'true', workspaceExpectation: JSON.stringify(expected), workspaceGuiDelivery: JSON.stringify(request.workspaceGuiDelivery)
  };
}

/** The maintained router with controlled Redis edges; no separate runner or network fixture. */
describe('Versioned GUI Redis owner delivery', () => {
  afterEach(() => sinon.restore());

  for (const action of ['gui_type', 'gui_screenshot'] as const) {
    it(`rechecks ${action} at the accepting private owner and sends only the original guest command`, async () => {
      let stored: { ok: boolean; workspaceSource?: unknown } | undefined;
      const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
        if (args[0] === 'GET') return args[1].includes(':owner:') ? JSON.stringify({ instanceId: 'local', generation: 2 }) : null;
        if (args[0] === 'EVAL') stored = JSON.parse(args[4]);
        return 'OK';
      });
      const authorize = sinon.spy(async (_proof: WorkspaceGuiDeliveryRequest, mode: 'private' | 'legacy') => { assert.equal(mode, 'private'); });
      const coordinator = new ToolInvocationCoordinator(), router = createRouter(sendCommand, coordinator, undefined, { authorize });
      const socket: SocketWrapper = { ...ownerSocket(), workspacePrivateGui: true };
      const sent: unknown[] = [];
      socket.send = raw => {
        const frame = JSON.parse(raw);
        sent.push(frame);
        coordinator.settle(frame.id, true, { completed: true }, workspaceSocketResponseScope('workspace-runner', socket));
      };
      installOwner(router, socket);
      const proof: WorkspaceGuiDeliveryRequest = {
        ...guiDelivery(), action, payload: action === 'gui_type' ? { text: 'original input' } : {},
        ...(action === 'gui_screenshot' ? { expectedEpoch: undefined } : {})
      };
      const handle = Reflect.get(router, 'handleRoutedRequest') as (input: Readonly<Record<string, string>>) => Promise<void>;
      await handle.call(router, guiFields(proof));
      sinon.assert.calledOnce(authorize);
      assert.deepEqual(authorize.firstCall.args[0], JSON.parse(JSON.stringify(proof)));
      assert.deepEqual(sent, [{ id: proof.commandId, action, payload: proof.payload }]);
      assert.equal(stored?.ok, true);
      assert.equal(JSON.stringify(sent).includes('verified-session'), false);
    });
  }

  for (const failure of ['revoked', 'missing-authorizer', 'missing-metadata', 'future-version', 'raw-bound', 'raw-private', 'generic-socket'] as const) {
    it(`refuses ${failure} without sending or manufacturing a terminal GUI receipt`, async () => {
      let stored: { ok: boolean; errorCode?: string } | undefined;
      const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
        if (args[0] === 'GET') return args[1].includes(':owner:') ? JSON.stringify({ instanceId: 'local', generation: 2 }) : null;
        if (args[0] === 'EVAL') stored = JSON.parse(args[4]);
        return 'OK';
      });
      const authorization = failure === 'missing-authorizer' ? undefined : { async authorize() { if (failure === 'revoked') throw new Error('Session revoked'); } };
      const router = createRouter(sendCommand, undefined, undefined, authorization), send = sinon.spy();
      const socket: SocketWrapper = { ...ownerSocket(), ...(failure !== 'generic-socket' ? { workspacePrivateGui: true as const } : {}) };
      socket.send = send;
      installOwner(router, socket);
      const input = guiFields();
      if (failure === 'missing-metadata') delete input.workspaceGuiDelivery;
      if (failure === 'future-version') {
        const proof = JSON.parse(input.workspaceGuiDelivery);
        proof.actor.version = 2;
        input.workspaceGuiDelivery = JSON.stringify(proof);
      }
      if (failure === 'raw-bound' || failure === 'raw-private') {
        input.action = 'gui_type';
        delete input.workspaceGuiDelivery;
        if (failure === 'raw-private') delete input.workspaceExpectation;
      }
      const handle = Reflect.get(router, 'handleRoutedRequest') as (input: Readonly<Record<string, string>>) => Promise<void>;
      await handle.call(router, input);
      sinon.assert.notCalled(send);
      assert.equal(stored?.ok, false);
      assert.equal(stored?.errorCode, 'socket_authorization_rejected');
      if (input.action === WORKSPACE_GUI_DELIVERY_ACTION) assert(sendCommand.getCalls().some(call => call.args[0][0] === 'SET'));
    });
  }

  it('serializes the required safe action and original actor across the existing request stream', async () => {
    let queued: Record<string, string> | undefined;
    const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
      if (args[0] === 'GET') return args[1].includes(':owner:') ? JSON.stringify({ instanceId: 'remote', generation: 2 })
        : JSON.stringify({ ok: true, result: { original: true }, workspaceSource: source });
      if (args[0] === 'XADD') queued = fields(args);
      return 'OK';
    });
    const proof = guiDelivery(), router = createRouter(sendCommand);
    await router.invoke(workspaceGuiInvocation(proof, { timeoutMs: 1000 }));
    assert(queued);
    assert.equal(queued.action, WORKSPACE_GUI_DELIVERY_ACTION);
    assert.equal(queued.payload, 'null');
    assert.deepEqual(JSON.parse(queued.workspaceGuiDelivery), proof);
    assert.deepEqual(JSON.parse(queued.workspaceExpectation), expected);
    assert.equal(queued.invocationId, proof.commandId);
  });
});


it('rechecks shared Redis ownership after the original GUI authorization awaits', async () => {
  let current = { instanceId: 'local', generation: 2 }, afterAuthorization = false, fencedAfterAuthorization = false;
  const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
    if (args[0] === 'GET' && args[1].includes(':owner:')) {
      if (afterAuthorization) fencedAfterAuthorization = true;
      return JSON.stringify(current);
    }
    return args[0] === 'GET' ? null : 'OK';
  });
  const router = createRouter(sendCommand, undefined, undefined, {
    async authorize() {
      await Promise.resolve();
      current = { instanceId: 'replacement', generation: 3 };
      afterAuthorization = true;
    }
  });
  const send = sinon.spy(), socket: SocketWrapper = { ...ownerSocket(), workspacePrivateGui: true, send };
  installOwner(router, socket);
  const handle = Reflect.get(router, 'handleRoutedRequest') as (input: Readonly<Record<string, string>>) => Promise<void>;
  await handle.call(router, guiFields());
  assert.equal(fencedAfterAuthorization, true);
  sinon.assert.notCalled(send);
});
