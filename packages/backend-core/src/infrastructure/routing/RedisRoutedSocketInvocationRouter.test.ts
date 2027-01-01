import type { SocketWrapper, WorkspaceWheelReplyPair } from '../../shared/types/SocketWrapper.js';
import { workspaceSocketResponseScope } from '../../shared/runtime/workspaces/workspaceSocketProvenance.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { WORKSPACE_GUI_DELIVERY_ACTION } from '../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { workspaceCommandHash } from '../../shared/utils/workspaceCommandIdentity.js';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createConfigService } from '../../config/config.js';
import { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { RedisConnection } from '../../shared/cache/redis/RedisClientManager.js';
import { RedisClientManagerImpl } from '../cache/RedisClientManagerImpl.js';
import { RedisRoutedSocketInvocationRouter } from './RedisRoutedSocketInvocationRouter.js';

describe('Redis reconnect reply completion', () => {
  afterEach(() => sinon.restore());

  for (const stalled of ['owner lookup', 'forwarding write']) {
    it(`returns a received reply despite a stalled ${stalled} and never forwards afterward`, async () => {
      let signalForwarding!: () => void;
      const forwardingStarted = new Promise<void>(resolve => { signalForwarding = resolve; });
      let publishReply!: (value: string) => void;
      const recordedReply = new Promise<string>(resolve => { publishReply = resolve; });
      let completeOwner!: (value: string) => void;
      const ownerLookup = new Promise<string>(resolve => { completeOwner = resolve; });
      let ownerReads = 0;
      let writes = 0;
      const sendCommand = sinon.stub().callsFake(async (args: string[]) => {
        if (args[0] === 'GET' && args[1].includes(':owner:')) {
          if (++ownerReads > 1) {
            if (stalled === 'owner lookup') {
              signalForwarding();
              return ownerLookup;
            }
            return JSON.stringify({ instanceId: 'new-owner', generation: 2 });
          }
          return JSON.stringify({ instanceId: 'remote', generation: 1 });
        }
        if (args[0] === 'XADD' && ++writes > 1) {
          signalForwarding();
          return ownerLookup;
        }
        if (args[0] === 'GET') return recordedReply;
        return 'OK';
      });
      const redis = sinon.createStubInstance(RedisClientManagerImpl);
      redis.getClient.returns({ sendCommand } as unknown as RedisConnection);
      const config = createConfigService({ nodeEnv: 'test' });
      const router = new RedisRoutedSocketInvocationRouter('workspace-runner', new ToolInvocationCoordinator(), redis,
        { deploymentMode: 'distributed', processRole: 'worker', instanceId: 'worker', distributed: true,
          hostsApi: false, hostsWorkers: true }, config, { info() {}, debug() {}, warn() {}, error() {} });
      const invocation = router.invoke({ targetId: 'workspace', action: 'exec', payload: { command: 'echo result' },
        timeoutMs: 2_000, idempotencyKey: 'command', replayOnReconnect: true });

      await forwardingStarted;
      assert.equal(ownerReads, 2);
      publishReply(JSON.stringify({ ok: true, result: 'recorded result' }));
      assert.equal(await invocation, 'recorded result');
      completeOwner(JSON.stringify({ instanceId: 'new-owner', generation: 2 }));
      await nextTurn();
      assert.equal(writes, stalled === 'owner lookup' ? 1 : 2);
    });
  }
});

describe('Redis routing connection failures', () => {
  afterEach(() => sinon.restore());

  for (const direction of ['request', 'reply'] as const) {
    it(`observes ${direction} reader socket errors without crashing the host`, async () => {
      const reader = new EventEmitter();
      let releaseRead!: () => void;
      const reading = new Promise<null>(resolve => { releaseRead = () => resolve(null); });
      const connection = Object.assign(reader, {
        isOpen: false,
        async connect() { connection.isOpen = true; },
        sendCommand: () => reading,
        destroy() { connection.isOpen = false; releaseRead(); },
      });
      const redis = sinon.createStubInstance(RedisClientManagerImpl);
      redis.getClient.returns({ duplicate: () => connection, sendCommand: async (args: string[]) => {
        if (args[0] === 'INCR') return 1;
        if (args[0] === 'GET') return args[1].includes(':owner:')
          ? JSON.stringify({ instanceId: 'remote', generation: 1 }) : null;
        return 'OK';
      } } as unknown as RedisConnection);
      const warn = sinon.spy();
      const router = new RedisRoutedSocketInvocationRouter('workspace-runner', new ToolInvocationCoordinator(), redis,
        { deploymentMode: 'distributed', processRole: 'worker', instanceId: 'local', distributed: true,
          hostsApi: false, hostsWorkers: true }, createConfigService({ nodeEnv: 'test' }),
        { info() {}, debug() {}, warn, error() {} });
      let invocation: Promise<unknown> | undefined;
      try {
        if (direction === 'request') await router.register('workspace', {
          connectionId: 'socket', userId: 'owner', route: '/runner', send() {}, on() {}, close() {},
        });
        else invocation = router.invoke({ targetId: 'workspace', action: 'exec', payload: {}, timeoutMs: 5000 })
          .catch(error => error);
        await nextTurn();
        assert(connection.isOpen, 'The public routing operation must open its dedicated reader');
        const failure = new Error('Socket closed with private connection details');
        assert.doesNotThrow(() => reader.emit('error', failure));
        assert.equal(warn.callCount, 1);
        assert.equal(warn.firstCall.args[1].reader, direction);
        assert(!JSON.stringify(warn.firstCall.args).includes(failure.message), 'Log safe categories, not connection details');
      } finally {
        await router.stop();
        if (invocation) assert.match(String(await invocation), /outcome_unknown/);
      }
    });
  }
});


describe('Initial SQL machine routing classification', () => {
  afterEach(() => sinon.restore());

  for (const classification of ['unavailable', 'legacy'] as const) {
    it(`uses Redis legacy ownership only for explicit ${classification} classification`, async () => {
      const sendCommand = sinon.stub().resolves(JSON.stringify({ instanceId: 'legacy', generation: 1 }));
      const redis = sinon.createStubInstance(RedisClientManagerImpl);
      redis.getClient.returns({ sendCommand } as unknown as RedisConnection);
      const router = new RedisRoutedSocketInvocationRouter('workspace-machine', new ToolInvocationCoordinator(), redis,
        { deploymentMode: 'distributed', processRole: 'api', instanceId: 'owner', distributed: true,
          hostsApi: true, hostsWorkers: false }, createConfigService({ nodeEnv: 'test' }),
        { info() {}, debug() {}, warn() {}, error() {} });
      router.bindMachineAuthority({ resolve: async () => ({ kind: classification }),
        assertCurrent: async () => { throw new Error('unused'); } });
      assert.equal(await router.isConnected('machine'), classification === 'legacy');
      assert.equal(sendCommand.callCount, classification === 'legacy' ? 1 : 0);
      await router.stop();
    });
  }
});

describe('Redis mixed legacy and certified machine delivery', () => {
  function setup(sendCommand: (command: string[]) => Promise<unknown>, coordinator = new ToolInvocationCoordinator(),
    scope: 'workspace-machine' | 'workspace-runner' | 'connected-device' = 'workspace-machine') {
    const redis = sinon.createStubInstance(RedisClientManagerImpl);
    redis.getClient.returns({ sendCommand } as unknown as RedisConnection);
    return new RedisRoutedSocketInvocationRouter(scope, coordinator, redis,
      { deploymentMode: 'distributed', processRole: 'api', instanceId: 'owner', distributed: true,
        hostsApi: true, hostsWorkers: false }, createConfigService({ nodeEnv: 'test' }),
      { info() {}, debug() {}, warn() {}, error() {} });
  }
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { resolve, promise };
  }
  it('drops the routed Code response waiter immediately when the physical connection closes', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const owner = { instanceId: 'owner', generation: 1 };
    const router = setup(async () => JSON.stringify(owner), coordinator, 'connected-device');
    const events = new EventEmitter();
    router['owners'].set('paired', owner);
    router['sockets'].set('paired', {
      route: 'agent', connectionId: 'physical', userId: 'owner',
      on: events.on.bind(events), close() {}, send() { events.emit('close'); },
    });
    try {
      await assert.rejects(router['invokeLocally']({
        targetId: 'paired', action: 'local_agent_code_workspace', timeoutMs: 5000,
      }, 'transfer', owner), /connection closed/);
      assert.equal(coordinator.isPending('transfer', 'connected-device'), false);
    } finally {
      await router.stop();
    }
  });

  it('routes a second device during a Code transfer while keeping the first device in order', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const owner = { instanceId: 'owner', generation: 1 };
    const router = setup(async () => JSON.stringify(owner), coordinator, 'connected-device');
    const sent: string[] = [];
    for (const target of ['busy', 'other']) {
      router['owners'].set(target, owner);
      router['sockets'].set(target, {
        route: 'agent', userId: 'owner', connectionId: target, on() {}, close() {},
        send(message) {
          const { id } = JSON.parse(message);
          sent.push(id);
          if (id !== 'transfer') coordinator.settle(id, true, 'ok', 'connected-device');
        },
      });
    }
    const code = 'local_agent_code_workspace';
    const start = Date.now();
    const entry = (id: string, target: string, op?: string) => [id, [
      'requesterInstanceId', 'code-owner', 'ownerGeneration', '1', 'replayOnReconnect', 'false',
      'invocationId', id, 'targetId', target, 'action', op ? code : 'local_agent_read_file', 'timeoutMs', '5000',
      'deadlineAt', String(start + (id === 'expired' ? 500 : 5000)),
      'payload', JSON.stringify(op ? { body: JSON.stringify({ op }), mac: 'signed' } : { filePath: 'notes.txt' }),
    ]];
    const entries = [entry('transfer', 'busy', 'syncGithubStream'), entry('read', 'busy'),
      entry('expired', 'busy'), entry('follow-up', 'busy', 'review'), entry('independent', 'other')];
    const reader = { sendCommand: async () => {
      if (entries.length) return [['stream', entries.splice(0)]];
      router['stopped'] = true;
      return null;
    } } as unknown as RedisConnection;
    router['getRequestReader'] = async () => reader;
    const now = sinon.stub(Date, 'now').returns(start);
    const pump = router['pumpRequests']();
    try {
      await nextTurn();
      assert.deepEqual(sent, ['transfer', 'independent']);
      now.returns(start + 1000);
      coordinator.settle('transfer', true, 'ok', 'connected-device');
      await pump;
      await Promise.all(router['concurrentDeliveries']);
      assert.deepEqual(sent, ['transfer', 'independent', 'read', 'follow-up']);
      assert.equal(router['deviceTails'].size, 0);
    } finally {
      now.restore();
      if (coordinator.isPending('transfer', 'connected-device')) coordinator.settle('transfer', false, 'stop', 'connected-device');
      await router.stop();
    }
  });

  const operation = { targetId: 'machine', action: 'machine.operation', payload: { operation: 'original' },
    idempotencyKey: 'original-invocation', replayOnReconnect: true, timeoutMs: 2_000 };

  for (const status of ['succeeded', 'dispatched'] as const) {
    it(`recovers a ${status} legacy invocation on an enabled mixed router without redelivery`, async () => {
      let reads = 0;
      const send = sinon.spy(async (command: string[]) => {
        assert.equal(command[0], 'GET');
        if (command[1].includes(':owner:')) return JSON.stringify({ instanceId: 'machine-owner', generation: 1 });
        assert(!command[1].includes(':route:') && !command[1].includes(':result:'));
        if (++reads === 1 && status === 'dispatched') return null;
        return JSON.stringify({ ok: true, result: 'original legacy reply' });
      });
      const router = setup(send);
      router.bindMachineAuthority({ resolve: async () => ({ kind: 'legacy' }), assertCurrent: async () => assert.fail() });
      router.bindMachineMetadata({
        begin: async input => ({ ...input, status, created: false }),
        update: async () => assert.fail('duplicate legacy request mutated its durable status'),
      });
      try { assert.equal(await router.invoke(operation), 'original legacy reply'); }
      finally { await router.stop(); }
      assert.equal(reads, status === 'succeeded' ? 1 : 2);
    });
  }

  it('refuses the legacy cache if SQL withdraws the original route during its read', async () => {
    let available = true;
    const router = setup(async command => {
      if (command[1].includes(':owner:')) return JSON.stringify({ instanceId: 'old-owner', generation: 1 });
      available = false;
      return JSON.stringify({ ok: true, result: 'stale legacy result' });
    });
    router.bindMachineAuthority({ resolve: async () => available ? { kind: 'legacy' } : { kind: 'unavailable' },
      assertCurrent: async () => assert.fail() });
    router.bindMachineMetadata({ begin: async input => ({ ...input, status: 'succeeded', created: false }),
      update: async () => assert.fail() });
    try { await assert.rejects(router.invoke(operation), /already_completed/); }
    finally { await router.stop(); }
  });

  it('shares one original physical send and receipt across simultaneous certified requests and a delayed duplicate', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const replies = new Map<string, string>(), signaled: string[] = [];
    const router = setup(async ([cmd, key, ...args]) => {
      if (cmd === 'GET') return replies.get(key) ?? null;
      if (cmd === 'EVAL') { replies.set(args[1], args[2]); return 1; }
      if (cmd === 'XADD') signaled.push(key);
      return 'OK';
    }, coordinator);
    const address = { connection: { machineId: '5b7efba8-9441-40a8-b5cc-a013ba766052',
      connectionId: '98b63f09-b670-49b5-b704-a192836214f5', generation: 1 },
      ownerInstanceId: 'owner', routeRegistrationId: '4d91a2b6-951a-4952-8eab-511ab779c246' };
    const current = () => ({ kind: 'current-v3' as const, address, dispatchState: 'active' as const,
      handoverId: null, commitId: null, credentialEpoch: 1, assignmentGeneration: 1, expiresAt: new Date(Date.now() + 5000) });
    router.bindMachineAuthority({ resolve: async () => current(), assertCurrent: async actual => {
      assert.deepEqual(actual, address);
      return current();
    } });
    const sent = deferred();
    const socket = { connectionId: address.connection.connectionId, userId: 'owner', route: '/machine',
      send: sinon.spy(() => sent.resolve()), on() {}, close() {} };
    router['machineSockets'].set(router['machineKey'](address), { address, socket });
    const fields = { targetId: address.connection.machineId, action: 'machine.operation', invocationId: 'original',
      machineRoute: JSON.stringify(address), replayOnReconnect: 'true', ownerGeneration: '1',
      deadlineAt: String(Date.now() + 2_000), payload: '{"operation":"original"}', timeoutMs: '2000', requesterInstanceId: 'first' };
    try {
      const first = router['handleRoutedRequest'](fields);
      await sent.promise;
      const second = router['handleRoutedRequest']({ ...fields, requesterInstanceId: 'second' });
      await router['handleRoutedRequest']({ ...fields, payload: '{"operation":"changed"}', requesterInstanceId: 'substituted' });
      await nextTurn();
      assert.equal(socket.send.callCount, 1);
      coordinator.settle(fields.invocationId, true, { writer: 'held' }, 'workspace-machine', address.connection.connectionId);
      await Promise.all([first, second]);
      await router['handleRoutedRequest']({ ...fields, requesterInstanceId: 'late' });
      assert.equal(socket.send.callCount, 1);
      assert.deepEqual(signaled.map(key => key.split(':').at(-1)).sort(), ['first','late','second']);
      assert.equal(replies.size, 2);
      for (const reply of replies.values()) assert.deepEqual(JSON.parse(reply), { ok: true, result: { writer: 'held' }, machineSource: address });
    } finally { await router.stop(); }
  });

  const expectation = JSON.stringify({ workspaceId: 'desktop', userId: 'owner', parentRunId: 'run', generation: 1 });
  const pendingRequests = [
    { name: 'original gesture', action: WORKSPACE_GUI_DELIVERY_ACTION, marker: ['replayOnReconnect', 'true', 'interactiveDrag', '1'] },
    { name: 'ordered progress', action: WORKSPACE_GUI_DELIVERY_ACTION, marker: ['replayOnReconnect', 'false', 'pointerProgress', '1'] },
    { name: 'journal read', action: 'command_status', marker: ['replayOnReconnect', 'false', 'workspaceExpectation', expectation] },
  ];
  for (const { name, action, marker } of pendingRequests) {
    it(`delivers the remote release while waiting for the ${name} reply`, async () => {
      const router = setup(async () => 'OK', new ToolInvocationCoordinator(), 'workspace-runner');
      const released = deferred();
      const events: string[] = [];
      const entries = [['1', ['action', action, 'targetId', 'desktop', ...marker, 'invocationId', 'press']],
        ['2', ['action', WORKSPACE_GUI_DELIVERY_ACTION, 'replayOnReconnect', 'false', 'invocationId', 'release']]];
      const reader = { sendCommand: async () => {
        if (entries.length) return [['stream', entries.splice(0)]];
        router['stopped'] = true;
        return null;
      } } as unknown as RedisConnection;
      router['getRequestReader'] = async () => reader;
      router['handleRoutedRequest'] = async fields => {
        events.push(fields.invocationId);
        if (fields.invocationId === 'press') {
          await released.promise;
          events.push('button up');
        } else released.resolve();
      };
      try {
        await router['pumpRequests']();
        assert.deepEqual(events, ['press', 'release', 'button up']);
      } finally { released.resolve(); await router.stop(); }
    });
  }

  describe('ordered wheel receipt on a different replica', () => {
    const binding = JSON.parse(expectation);
    const payload = { x: 10, y: 20, scroll_x: 0, scroll_y: 1 };
    const gui = { binding, expectedEpoch: 3, commandId: 'wheel', action: 'gui_scroll', payload,
      actor: { version: 1, kind: 'human', viewId: 'view', operationId: 'scroll',
        session: { userId: 'owner', sessionId: 'session', authSessionVersion: 1, accessExpiresAt: 2000000000000 } } };
    const original = { targetId: 'desktop', workspaceExpectation: expectation, ownerGeneration: '9',
      requesterInstanceId: 'frontend', invocationId: 'wheel', action: WORKSPACE_GUI_DELIVERY_ACTION,
      replayOnReconnect: 'true', payload: 'null', timeoutMs: '5000', workspaceGuiDelivery: JSON.stringify(gui) };
    const query = { commandId: 'wheel', requestHash: workspaceCommandHash('gui_scroll', payload), waitForGuiReceipt: true };
    const read = { targetId: 'desktop', workspaceExpectation: expectation, ownerGeneration: '9', requesterInstanceId: 'frontend',
      action: 'command_status', replayOnReconnect: 'false', invocationId: 'read', payload: JSON.stringify(query) };
    const key = { ...original, invocationId: 'next-key', workspaceGuiDelivery: JSON.stringify({ ...gui, action: 'gui_type', commandId: 'next-key' }) };

    it('binds reply eligibility to both real waiter IDs and the original physical owner', async () => {
      const coordinator = new ToolInvocationCoordinator(), owner = { instanceId: 'owner', generation: 9 };
      const router = setup(async () => JSON.stringify(owner), coordinator, 'workspace-runner');
      const sent = deferred(), release = sinon.spy();
      let pair: WorkspaceWheelReplyPair | undefined;
      const socket: SocketWrapper = { route: 'runner', runId: 'desktop', userId: 'owner', connectionId: 'physical',
        workspaceGeneration: 1, workspaceParentRunId: 'run', workspacePrivateGui: true,
        assertAuthorized: async () => {}, close() {}, on() {}, send: () => sent.resolve(),
        expectWheelReceiptReplies: eligible => { pair = eligible; return release; } };
      router['owners'].set('desktop', owner); router['sockets'].set('desktop', socket);
      const responseScope = workspaceSocketResponseScope('workspace-runner', socket);
      const boundRead = router['invokeLocally']({ targetId: 'desktop', action: 'command_status', payload: query,
        timeoutMs: 2000, replayOnReconnect: false, workspaceExpectation: binding }, 'read', owner, Date.now() + 2000,
      { wheelId: original.invocationId, requestHash: query.requestHash });
      try {
        await sent.promise;
        assert(pair);
        // The read can reach the wire before the wheel's slower dispatch authorization completes.
        assert.equal(pair.isCurrent(true), false);
        const wrongConnection = coordinator.waitFor('wheel', 2000, 'different-physical-socket');
        assert.equal(pair.isCurrent(true), false);
        coordinator.settle('wheel', true, {}, 'different-physical-socket'); await wrongConnection;
        const wheelWaiter = coordinator.waitFor('wheel', 2000, responseScope);
        assert.equal(pair.isCurrent(true), true);
        router['owners'].set('desktop', { ...owner, generation: 10 }); assert.equal(pair.isCurrent(true), false);
        router['owners'].set('desktop', owner);
        router['sockets'].set('desktop', { ...socket, connectionId: 'replacement' }); assert.equal(pair.isCurrent(true), false);
        router['sockets'].set('desktop', socket);
        coordinator.settle('wheel', true, {}, responseScope); await wheelWaiter;
        assert.equal(pair.isCurrent(true), false); assert.equal(pair.isCurrent(false), true);
        coordinator.settle('read', true, { status: 'completed' }, responseScope); await boundRead;
        assert.equal(pair.isCurrent(false), false); sinon.assert.calledOnce(release);
      } finally { await router.stop(); }
    });

    function runQueue(first: Record<string, string>, rest: Record<string, string>[]) {
      const started: string[] = [], removed: string[] = [];
      const pairs: { wheelId: string; requestHash: string; readId: string }[] = [];
      const wheelDone = deferred(), readDone = deferred(), firstStarted = deferred();
      const router = setup(async command => {
        if (command[0] === 'XDEL') removed.push(command[2]);
        return 'OK';
      }, new ToolInvocationCoordinator(), 'workspace-runner');
      const batches = [[first], rest];
      router['getRequestReader'] = async () => ({ sendCommand: async () => {
        const rows = batches.shift();
        if (rows) return [['stream', rows.map(row => [row.invocationId, Object.entries(row).flat()])]];
        router['stopped'] = true;
        return null;
      } }) as unknown as RedisConnection;
      router['handleRoutedRequest'] = async (fields, wheel) => {
        if (wheel) pairs.push({ ...wheel, readId: fields.invocationId });
        started.push(fields.invocationId);
        if (fields.invocationId === first.invocationId) {
          firstStarted.resolve();
          await wheelDone.promise;
        } else if (fields.invocationId === 'read') await readDone.promise;
      };
      const pump = router['pumpRequests']();

      return { started, removed, paired: pairs, firstStarted, wheelDone, readDone, pump, router,
        async finish() { wheelDone.resolve(); readDone.resolve(); await pump; await router.stop(); } };
    }

    it('overlaps only one matching status, even across two stream reads, and preserves the following write', async () => {
      const h = runQueue(original, [read, { ...read, invocationId: 'duplicate' }, key]);
      try {
        await h.firstStarted.promise; await nextTurn();
        assert.deepEqual(h.started, ['wheel', 'read']);
        assert.deepEqual(h.removed, h.started);
        h.readDone.resolve(); await nextTurn();
        assert.deepEqual(h.started, ['wheel', 'read']);
        h.wheelDone.resolve(); await h.pump;
        assert.deepEqual(h.started, ['wheel', 'read', 'duplicate', 'next-key']);
        assert.deepEqual(h.paired, [{ wheelId: 'wheel', readId: 'read', requestHash: query.requestHash }]);
      } finally { await h.finish(); }
    });

    it('retains an intervening write in Redis and never looks past it', async () => {
      const h = runQueue(original, [key, read]);
      try {
        await h.firstStarted.promise; await nextTurn();
        assert.deepEqual(h.started, ['wheel']);
        assert.deepEqual(h.removed, ['wheel']);
        h.wheelDone.resolve(); await h.pump;
        assert.deepEqual(h.started, ['wheel', 'next-key', 'read']);
        assert.deepEqual(h.paired, []);
      } finally { await h.finish(); }
    });

    for (const [name, changes] of Object.entries({
      'other command': { payload: JSON.stringify({ ...query, commandId: 'different' }) },
      'other hash': { payload: JSON.stringify({ ...query, requestHash: 'changed' }) },
      'other target': { targetId: 'other' }, 'other owner instance generation': { ownerGeneration: '10' },
      'other workspace generation': { workspaceExpectation: JSON.stringify({ ...binding, generation: 2 }) },
      'other user': { workspaceExpectation: JSON.stringify({ ...binding, userId: 'bob' }) },
      'other run': { workspaceExpectation: JSON.stringify({ ...binding, parentRunId: 'other' }) },
      'other requester': { requesterInstanceId: 'another' }, 'replaying query': { replayOnReconnect: 'true' },
      'normal query': { payload: JSON.stringify({ ...query, waitForGuiReceipt: false }) },
      'unexpected status argument': { payload: JSON.stringify({ ...query, extra: true }) },
      'malformed status': { payload: '?' },
    })) {
      it(`keeps a ${name} behind the original wheel`, async () => {
        const h = runQueue(original, [{ ...read, ...changes }]);
        try {
          await h.firstStarted.promise; await nextTurn();
          assert.deepEqual(h.started, ['wheel']);
          assert.deepEqual(h.removed, ['wheel']);
        } finally { await h.finish(); }
      });
    }

    for (const [name, changes] of Object.entries({
      'run wheel': { workspaceGuiDelivery: JSON.stringify({ ...gui, actor: { version: 1, kind: 'run', runId: 'run', providerToolCallId: 'tool' } }) },
      'mismatched owner': { workspaceGuiDelivery: JSON.stringify({ ...gui, binding: { ...binding, userId: 'bob' } }) },
      'mismatched command': { workspaceGuiDelivery: JSON.stringify({ ...gui, commandId: 'other' }) },
      'legacy GUI input': { action: 'gui_scroll' },
    })) {
      it(`keeps a ${name} serial`, async () => {
        const h = runQueue({ ...original, ...changes }, [read]);
        try {
          await h.firstStarted.promise; await nextTurn();
          assert.deepEqual(h.started, ['wheel']);
        } finally { await h.finish(); }
      });
    }

    it('drains the original and matching lookup on stop without consuming the blocked write', async () => {
      const h = runQueue(original, [read, key]);
      try {
        await h.firstStarted.promise; await nextTurn();
        assert.deepEqual(h.started, ['wheel', 'read']);
        let stopped = false;
        const stopping = h.router.stop().then(() => { stopped = true; });
        h.wheelDone.resolve(); await nextTurn();
        assert.equal(stopped, false);
        assert.deepEqual(h.removed, ['wheel', 'read']);
        h.readDone.resolve(); await stopping; await h.pump;
        assert.deepEqual(h.started, ['wheel', 'read']);
      } finally { await h.finish(); }
    });
  });

  it('limits independent journal reads for the same workspace and resumes after settlement', async () => {
    const router = setup(async () => 'OK', new ToolInvocationCoordinator(), 'workspace-runner');
    const started: string[] = [];
    const secondStarted = deferred(), release = deferred();
    const entries = ['one', 'two', 'three'].map((id, index) => [String(index + 1), [
      'action', 'command_status', 'targetId', 'desktop', 'workspaceExpectation',
      JSON.stringify({ workspaceId: 'desktop', userId: 'owner', parentRunId: 'run', generation: 1 }),
      'replayOnReconnect', 'false', 'invocationId', id,
    ]]);
    router['getRequestReader'] = async () => ({ sendCommand: async () => {
      if (entries.length) return [['stream', entries.splice(0)]];
      router['stopped'] = true;
      return null;
    } }) as unknown as RedisConnection;
    router['handleRoutedRequest'] = async fields => {
      started.push(fields.invocationId);
      if (fields.invocationId === 'two') secondStarted.resolve();
      await release.promise;
    };
    const pump = router['pumpRequests']();
    try {
      await secondStarted.promise;
      await nextTurn();
      assert.deepEqual(started, ['one', 'two']);
      release.resolve();
      await pump;
      assert.deepEqual(started, ['one', 'two', 'three']);
    } finally { release.resolve(); await router.stop(); }
  });

  for (const native of [false, true]) {
    it(`keeps the next ${native ? 'saturated native' : 'legacy'} entry unread until delivery capacity returns`, async () => {
      const limit = native ? 1024 : 1, deleted: string[] = [], started: string[] = [];
      const first = deferred(), full = deferred(), drained = deferred();
      const router = setup(async command => { if (command[0] === 'XDEL') deleted.push(command[2]); return 'OK'; });
      if (native) router.bindMachineAuthority({ resolve: async () => ({ kind: 'unavailable' }), assertCurrent: async () => assert.fail() });
      let next = 0;
      const reader = { sendCommand: async () => {
        const entries = [];
        while (next <= limit && entries.length < 10) {
          const id = String(++next);
          entries.push([id, ['action','machine.operation','invocationId',id,'replayOnReconnect','true',
            ...(native ? ['machineRoute','certified'] : [])]]);
        }
        if (!entries.length) { router['stopped'] = true; return null; }
        return [['stream', entries]];
      } } as unknown as RedisConnection;
      router['getRequestReader'] = async () => reader;
      router['handleRoutedRequest'] = async fields => {
        started.push(fields.invocationId);
        if (started.length === limit) full.resolve();
        if (started.length === limit + 1) drained.resolve();
        await first.promise;
      };
      const pump = router['pumpRequests']();
      try {
        await full.promise; await nextTurn();
        assert.equal(deleted.length, limit);
        first.resolve(); await drained.promise; await pump;
        assert.deepEqual(deleted, started);
        assert.equal(new Set(started).size, limit + 1);
      } finally { first.resolve(); await router.stop(); }
    });
  }
});
