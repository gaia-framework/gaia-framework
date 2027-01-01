import createKnex from 'knex';
import { KnexRoutedInvocationMetadataStore } from './KnexRoutedInvocationMetadataStore.js';
import { up as guiMetadataTable } from '../../modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260726000100_add_workspace_routed_invocations.js';
import { freshWorkspaceCommandClaim, markWorkspaceGuiControlBeforeSend, WorkspaceGuiControlNotAdmittedError } from '../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { WorkspaceGuiControlError } from '../../modules/workspaces/domain/models/WorkspaceGuiControl.js';
import { workspaceCommandId } from '../../shared/utils/workspaceCommandIdentity.js';

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { MachineRouteAddress, MachineRoutedConnectionAuthority } from '../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { RoutedInvocationMetadataStore } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import assert from 'node:assert/strict';
import { workspaceGuiInvocation } from '../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { workspaceSocketResponseScope } from '../../shared/runtime/workspaces/workspaceSocketProvenance.js';
import type { WorkspaceGuiDeliveryRequest, WorkspaceGuiDeliveryAuthorization } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { SocketAuthorizationError } from '../../shared/types/SocketAuthorizationError.js';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { ToolInvocationCoordinator } from "../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js";
import { SocketWrapper } from "../../shared/types/SocketWrapper.js";
import { LocalSocketInvocationRouter } from "./LocalSocketInvocationRouter.js";

use(chaiAsPromised);

describe("LocalSocketInvocationRouter", () => {

  afterEach(() => sinon.restore());

  it('refuses missing SQL machine authority instead of falling through to a registered legacy socket', async () => {
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'workspace-machine'), send = sinon.spy();
    router.bindMachineAuthority({ resolve: async () => ({ kind: 'unavailable' }), assertCurrent: async () => { throw new Error('unavailable'); } });
    await router.register('machine', { ...createSocket('legacy'), send });
    expect(await router.isConnected('machine')).to.equal(false);
    await expect(router.invoke({ targetId: 'machine', action: 'machine.operation', timeoutMs: 100 })).to.be.rejectedWith('unavailable');
    sinon.assert.notCalled(send); await router.stop();
  });
  it('keeps prepared machine slots undiscoverable and retires only the exact registration', async () => {
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'workspace-machine');
    const connection = { machineId: randomUUID(), connectionId: randomUUID(), generation: 1 };
    let address: MachineRouteAddress | undefined;
    const authority: MachineRoutedConnectionAuthority = { resolve: async () => address ? { kind: 'current-v3', address,
      dispatchState: 'active', handoverId: null, commitId: null, credentialEpoch: 1, assignmentGeneration: 1, expiresAt: new Date(Date.now() + 1000) } : { kind: 'unavailable' },
    assertCurrent: async () => { throw new Error('unused'); } };
    const metadata: RoutedInvocationMetadataStore = { begin: async () => { throw new Error('unused'); }, update: async () => {} };
    router.bindMachineAuthority(authority); router.bindMachineMetadata(metadata); await router.readyMachineSlots();
    const prepared = await router.prepareMachineSlot(connection, createSocket(connection.connectionId));
    expect(await router.isConnected(connection.machineId)).to.equal(false); address = prepared;
    expect(await router.isConnected(connection.machineId)).to.equal(true);
    await router.retireMachineSlot({ ...prepared, routeRegistrationId: randomUUID() });
    expect(await router.isConnected(connection.machineId)).to.equal(true);
    await router.retireMachineSlot(prepared); expect(await router.isConnected(connection.machineId)).to.equal(false); await router.stop();
  });

  it('counts a deferred first SQL machine route lookup against the original caller deadline before metadata or dispatch', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000 }), pending = await pendingMachineRoute();
    const delivery = pending.router.invoke(pending.request), failure = expect(delivery).to.be.rejectedWith('invocation_deadline_exceeded');
    await clock.tickAsync(101); pending.resolve(); await failure;
    sinon.assert.notCalled(pending.begin); sinon.assert.notCalled(pending.send); sinon.assert.notCalled(pending.waitFor);
    await pending.router.stop();
  });

  it('retains the original metadata deadline and only the remaining response time after the first SQL machine lookup', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000 }), pending = await pendingMachineRoute();
    const delivery = pending.router.invoke(pending.request);
    await clock.tickAsync(70); pending.resolve();
    expect(await delivery).to.deep.equal({ state: 'stopped' });
    sinon.assert.calledOnce(pending.begin); expect(pending.begin.firstCall.args[0].deadlineAt.getTime()).to.equal(1_000_100);
    sinon.assert.calledOnce(pending.send); sinon.assert.calledOnce(pending.waitFor);
    expect(pending.waitFor.firstCall.args[1]).to.equal(30);
    expect(JSON.parse(pending.send.firstCall.args[0]).deadlineAt).to.equal(1_000_100);
    await pending.router.stop();
  });

  it('uses the persisted earlier deadline after begin rather than a retry caller budget', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000 }), pending = await pendingMachineRoute(1_000_075);
    const delivery = pending.router.invoke(pending.request);
    await clock.tickAsync(70); pending.resolve(); expect(await delivery).to.deep.equal({ state: 'stopped' });
    expect(pending.waitFor.firstCall.args[1]).to.equal(5);
    expect(JSON.parse(pending.send.firstCall.args[0]).deadlineAt).to.equal(1_000_075);
    await pending.router.stop();
  });

  it("preserves the existing correlated WebSocket invocation behavior", async () => {
    const coordinator = new ToolInvocationCoordinator();
    const sent: string[] = [];
    const socket = {
      send(message: string) {
        sent.push(message);
        const parsed = JSON.parse(message) as { id: string };

        coordinator.settle(parsed.id, true, { ok: true });
      },
    } as SocketWrapper;
    const router = new LocalSocketInvocationRouter(coordinator);

    await router.register("target-1", socket);
    const result = await router.invoke({
      targetId: "target-1",
      action: "read_file",
      payload: { path: "README.md" },
      timeoutMs: 1_000,
      idempotencyKey: "invocation-1",
    });

    expect(result).to.deep.equal({ ok: true });
    expect(JSON.parse(sent[0])).to.deep.equal({
      id: "invocation-1",
      action: "read_file",
      payload: { path: "README.md" },
    });
  });

  it('ends pending Code replies on the original socket without interrupting a replacement', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const router = new LocalSocketInvocationRouter(coordinator, 'connected-device');
    const events = new EventEmitter();
    const request = { targetId: 'paired', action: 'local_agent_code_workspace', timeoutMs: 5000 };
    let sent!: () => void;
    const dispatched = new Promise<void>(resolve => { sent = resolve; });
    await router.register('paired', { ...createSocket('old'), on: events.on.bind(events), send: sent });
    const pending = router.invoke({ ...request, idempotencyKey: 'old' });
    await dispatched;
    await router.register('paired', {
      ...createSocket('new'),
      send() {
        events.emit('close');
        coordinator.settle('new', true, 'ok', 'connected-device');
      },
    });
    const failure = assert.rejects(pending, /connection closed/);
    assert.equal(await router.invoke({ ...request, idempotencyKey: 'new' }), 'ok');
    await failure;
    assert.equal(coordinator.isPending('old', 'connected-device'), false);
    await router.stop();
  });

  it("removes local authority during unregister and stop", async () => {
    const router = new LocalSocketInvocationRouter(
      new ToolInvocationCoordinator(),
    );
    const socket: SocketWrapper = {
      connectionId: "connection-1",
      userId: "user-1",
      route: "runner",
      send() {},
      on() {},
      close() {},
    };

    await router.register("target-1", socket);

    expect(await router.isConnected("target-1")).to.equal(true);
    await router.unregister("target-1");

    expect(await router.isConnected("target-1")).to.equal(false);

    await router.register("target-2", socket);
    await router.stop();

    expect(await router.isConnected("target-2")).to.equal(false);
  });

  it("does not let a stale socket unregister its replacement", async () => {
    const router = new LocalSocketInvocationRouter(
      new ToolInvocationCoordinator(),
    );
    const oldSocket = createSocket("connection-old");
    const newSocket = createSocket("connection-new");

    const firstGeneration = await router.register("target-1", oldSocket);
    const secondGeneration = await router.register("target-1", newSocket);

    expect(firstGeneration).to.equal(1);
    expect(secondGeneration).to.equal(2);
    expect(await router.unregister("target-1", oldSocket)).to.equal(false);
    expect(await router.isConnected("target-1")).to.equal(true);
    expect(await router.unregister("target-1", newSocket)).to.equal(true);
    expect(await router.isConnected("target-1")).to.equal(false);
  });

  it("revalidates route-specific authority immediately before dispatch", async () => {
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator());
    let sent = false;
    const socket = {
      ...createSocket("connection-1"),
      assertAuthorized: async () => { throw new Error("authority_revoked"); },
      send() {
        sent = true;
      },
    };

    await router.register("target-1", socket);

    await expect(router.invoke({
      targetId: "target-1",
      action: "scheduled_delivery.deliver",
      timeoutMs: 1_000,
      idempotencyKey: "attempt-1",
    })).to.be.rejectedWith("authority_revoked");
    expect(sent).to.equal(false);
  });

  it("restores the still-registered receiver when the latest receiver disconnects", async () => {
    const coordinator = new ToolInvocationCoordinator();
    const router = new LocalSocketInvocationRouter(coordinator, 'bot-delivery');
    const sent: string[] = [];
    const older = {
      ...createSocket("connection-older"),
      send(message: string) {
        sent.push("older");

        const invocation = JSON.parse(message) as { id: string };

        coordinator.settle(invocation.id, true, { outcome: "delivered" }, 'bot-delivery');
      },
    };
    const newer = createSocket("connection-newer");

    await router.register("service-1:slack_bot", older);
    await router.register("service-1:slack_bot", newer);

    expect(await router.unregister("service-1:slack_bot", newer)).to.equal(true);
    expect(await router.isConnected("service-1:slack_bot")).to.equal(true);
    expect(await router.invoke({ targetId: "service-1:slack_bot", action: "scheduled_delivery.deliver", timeoutMs: 1_000 }))
      .to.deep.equal({ outcome: "delivered" });
    expect(sent).to.deep.equal(["older"]);
  });

  it("keeps duplicate registrations idempotent without replacing the latest receiver", async () => {
    const coordinator = new ToolInvocationCoordinator();
    const router = new LocalSocketInvocationRouter(coordinator, 'bot-delivery');
    const sent: string[] = [];
    const older = createSocket("older");
    const newer = {
      ...createSocket("newer"),
      send(message: string) {
        sent.push("newer");
        coordinator.settle(JSON.parse(message).id, true, "newer", 'bot-delivery');
      },
    };

    expect(await router.register("target-1", older)).to.equal(1);
    expect(await router.register("target-1", newer)).to.equal(2);
    expect(await router.register("target-1", older)).to.equal(1);
    expect(await router.register("target-1", newer)).to.equal(2);
    expect(await router.invoke({ targetId: "target-1", action: "deliver", timeoutMs: 1_000 })).to.equal("newer");
    expect(sent).to.deep.equal(["newer"]);
    await router.unregister("target-1", newer);
    await router.unregister("target-1", older);

    expect(await router.isConnected("target-1")).to.equal(false);
  });

  it("never restores an unregistered receiver or a receiver from another target", async () => {
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'bot-delivery');
    const retired = createSocket("retired");
    const current = createSocket("current");
    const foreign = { ...createSocket("foreign"), userId: "another-user" };

    await router.register("service-1:slack_bot", retired);
    await router.register("service-1:slack_bot", current);
    await router.register("service-2:slack_bot", foreign);

    expect(await router.unregister("service-1:slack_bot", foreign)).to.equal(false);
    expect(await router.unregister("service-1:slack_bot", retired)).to.equal(false);
    await router.unregister("service-1:slack_bot", current);

    expect(await router.isConnected("service-1:slack_bot")).to.equal(false);
    expect(await router.isConnected("service-2:slack_bot")).to.equal(true);
  });

  it("revalidates a restored receiver before sending any invocation", async () => {
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'bot-delivery');
    let sent = false;
    const revoked = {
      ...createSocket("revoked"),
      assertAuthorized: async () => { throw new Error("authority_revoked"); },
      send() {
        sent = true;
      },
    };
    const newer = createSocket("newer");

    await router.register("target-1", revoked);
    await router.register("target-1", newer);
    await router.unregister("target-1", newer);

    await expect(router.invoke({ targetId: "target-1", action: "deliver", timeoutMs: 1_000 }))
      .to.be.rejectedWith("authority_revoked");
    expect(sent).to.equal(false);
  });

  for (const operation of ['unregister', 'close', 'stop'] as const) {
    it(`clears retained receivers when the target is removed through ${operation}`, async () => {
      const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'bot-delivery');
      const closed: string[] = [];
      const older = { ...createSocket("older"), close() {
        closed.push("older");
      } };
      const newer = { ...createSocket("newer"), close() {
        closed.push("newer");
      } };

      await router.register("target-1", older);
      await router.register("target-1", newer);

      if (operation === 'unregister') await router.unregister("target-1");
      else if (operation === 'close') await router.close({ targetId: "target-1", timeoutMs: 1_000 });
      else await router.stop();

      expect(await router.isConnected("target-1")).to.equal(false);
      expect(await router.unregister("target-1", newer)).to.equal(false);
      expect(await router.isConnected("target-1")).to.equal(false);

      if (operation === 'close') expect(closed).to.deep.equal(["older", "newer"]);

      const fresh = createSocket("fresh");

      await router.register("target-1", fresh);
      await router.unregister("target-1", fresh);

      expect(await router.isConnected("target-1")).to.equal(false);
    });
  }

  for (const scope of ['default', 'connected-device', 'workspace-runner'] as const) {
    it(`preserves replacement and generation semantics for ${scope} routes`, async () => {
      const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), scope);
      const older = createSocket("older");
      const newer = createSocket("newer");

      expect(await router.register("target-1", older)).to.equal(1);
      expect(await router.register("target-1", older)).to.equal(2);
      expect(await router.register("target-1", newer)).to.equal(3);
      await router.unregister("target-1", newer);

      expect(await router.isConnected("target-1")).to.equal(false);
    });
  }

  it("cancels a pending routed invocation from its transient caller signal", async () => {
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'workspace-runner');
    const controller = new AbortController();
    let sent!: () => void;
    const sentOriginal = new Promise<void>(resolve => { sent = resolve; });
    const send = sinon.spy(() => sent());
    await router.register("target-1", { ...createSocket("connection-1"), send });

    const invocation = router.invoke({
      targetId: "target-1",
      action: "publish_artifacts",
      timeoutMs: 30_000,
      abortSignal: controller.signal,
    });
    await sentOriginal;
    sinon.assert.calledOnce(send);
    controller.abort(new Error("Run cancelled"));

    await expect(invocation).to.be.rejectedWith("Run cancelled");
  });

  it("does not create a waiter or dispatch when cancelled during authorization", async () => {
    const pending = await pendingAuthorization();
    const controller = new AbortController();
    const invocation = pending.router.invoke({ targetId: "target-1", action: "publish_artifacts",
      timeoutMs: 1_000, abortSignal: controller.signal });

    controller.abort(new Error("Run cancelled during authorization"));
    pending.authorize();

    await expect(invocation).to.be.rejectedWith("Run cancelled during authorization");
    sinon.assert.notCalled(pending.send);
    sinon.assert.notCalled(pending.waitFor);
  });

  it("does not create a waiter or dispatch after authorization consumes the original deadline", async () => {
    const clock = sinon.useFakeTimers();
    const pending = await pendingAuthorization();
    const invocation = pending.router.invoke({ targetId: "target-1", action: "publish_artifacts", timeoutMs: 1_000 });

    clock.tick(1_000);
    pending.authorize();

    await expect(invocation).to.be.rejectedWith("Socket authorization is temporarily unavailable");
    sinon.assert.notCalled(pending.send);
    sinon.assert.notCalled(pending.waitFor);
  });

  for (const change of ['replacement', 'unregister', 'stop', 'same socket registration', 'stop and same socket registration'] as const) {
    it(`does not dispatch after ${change} changes ownership during authorization`, async () => {
      const pending = await pendingAuthorization();
      const invocation = pending.router.invoke({ targetId: "target-1", action: "publish_artifacts", timeoutMs: 1_000 });

      if (change === 'replacement') await pending.router.register("target-1", createSocket("connection-2"));
      else if (change === 'unregister') await pending.router.unregister("target-1", pending.socket);
      else if (change === 'stop') await pending.router.stop();
      else if (change === 'stop and same socket registration') {
        await pending.router.stop();
        await pending.router.register("target-1", pending.socket);
      }
      else await pending.router.register("target-1", pending.socket);

      pending.authorize();

      await expect(invocation).to.be.rejectedWith("socket_owner_stale");
      sinon.assert.notCalled(pending.send);
      sinon.assert.notCalled(pending.waitFor);
    });
  }

  it("keeps only the original remaining response time after authorization", async () => {
    const clock = sinon.useFakeTimers();
    const pending = await pendingAuthorization();
    const invocation = pending.router.invoke({ targetId: "target-1", action: "publish_artifacts", timeoutMs: 1_000 });

    clock.tick(750);
    pending.authorize();
    await clock.tickAsync(0);

    sinon.assert.calledOnce(pending.send);
    sinon.assert.calledOnce(pending.waitFor);
    expect(pending.waitFor.firstCall.args[1]).to.equal(250);
    const rejection = expect(invocation).to.be.rejectedWith(/^agent timed\u2011out$/u);
    await clock.tickAsync(250);
    await rejection;
  });
});

async function pendingAuthorization() {
  const coordinator = new ToolInvocationCoordinator();
  const waitFor = sinon.spy(coordinator, 'waitFor');
  const router = new LocalSocketInvocationRouter(coordinator);
  let authorize!: () => void;
  const authorization = new Promise<void>(resolve => { authorize = resolve; });
  const send = sinon.spy();
  const socket = { ...createSocket("connection-1"), assertAuthorized: () => authorization, send };

  await router.register("target-1", socket);

  return { router, socket, send, waitFor, authorize };
}

function createSocket(connectionId: string): SocketWrapper {
  return {
    connectionId,
    userId: "user-1",
    route: "runner",
    send() {},
    on() {},
    close() {},
  };
}


const guiBinding = { workspaceId: 'private-workspace', userId: 'owner', parentRunId: 'run', generation: 3 };
function guiProof(action: 'gui_type' | 'gui_screenshot' = 'gui_type'): WorkspaceGuiDeliveryRequest {
  return { binding: { ...guiBinding }, commandId: 'original-command', action, payload: action === 'gui_type' ? { text: 'original' } : {},
    ...(action === 'gui_type' ? { expectedEpoch: 2 } : {}), actor: { version: 1, kind: 'human', viewId: 'view', operationId: 'operation',
      session: { userId: 'owner', sessionId: 'verified-session', authSessionVersion: 1, accessExpiresAt: Date.now() + 60_000 } } };
}

async function guiRouter(authorization?: WorkspaceGuiDeliveryAuthorization, privateGui = true) {
  const coordinator = new ToolInvocationCoordinator(), sent: Array<{id:string;action:string;payload:unknown}> = [];
  const router = new LocalSocketInvocationRouter(coordinator, 'workspace-runner', authorization);
  const socket: SocketWrapper = { route: 'runner', runId: guiBinding.workspaceId, userId: guiBinding.userId,
    workspaceGeneration: guiBinding.generation, workspaceParentRunId: guiBinding.parentRunId, connectionId: 'private-connection',
    ...(privateGui ? { workspacePrivateGui: true as const } : {}), assertAuthorized: async () => {}, on() {}, close() {},
    send(raw) { const frame = JSON.parse(raw); sent.push(frame);
      coordinator.settle(frame.id, true, { original: true }, workspaceSocketResponseScope('workspace-runner', socket)); } };
  await router.register(guiBinding.workspaceId, socket);

  return { router, sent };
}

describe('Local private GUI delivery', () => {
  for (const action of ['gui_type', 'gui_screenshot'] as const) {
    it(`checks owner authority before unwrapping original ${action} and omits session metadata from the guest`, async () => {
      const authorize = sinon.spy(async (_proof: WorkspaceGuiDeliveryRequest) => {}), fixture = await guiRouter({ authorize });
      const proof = guiProof(action); await fixture.router.invoke(workspaceGuiInvocation(proof, { timeoutMs: 1000 }));
      sinon.assert.calledOnce(authorize); assert.deepEqual(authorize.firstCall.args[0], proof);
      assert.deepEqual(fixture.sent, [{ id: proof.commandId, action, payload: proof.payload }]);
      assert.equal(JSON.stringify(fixture.sent).includes('verified-session'), false);
    });
  }
  it('never sends when authorization revokes during its original asynchronous check', async () => {
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; }), pending = new Promise<void>(resolve => { release = resolve; });
    const fixture = await guiRouter({ async authorize() { enter(); await pending; throw new Error('Session revoked'); } });
    const invocation = fixture.router.invoke(workspaceGuiInvocation(guiProof(), { timeoutMs: 1000 }));
    const rejected = assert.rejects(invocation, error => error instanceof SocketAuthorizationError && error.reason === 'rejected');
    await entered; assert.deepEqual(fixture.sent, []); release(); await rejected; assert.deepEqual(fixture.sent, []);
  });
  it('refuses a missing gate or non-negotiated socket and refuses raw GUI on a private socket', async () => {
    for (const fixture of [await guiRouter(), await guiRouter({ async authorize() {} }, false)]) {
      await assert.rejects(fixture.router.invoke(workspaceGuiInvocation(guiProof(), { timeoutMs: 1000 })), SocketAuthorizationError);
      assert.deepEqual(fixture.sent, []);
    }
    const fixture = await guiRouter({ async authorize() {} });
    await assert.rejects(fixture.router.invoke({ targetId: guiBinding.workspaceId, action: 'gui_type', payload: {}, timeoutMs: 1000 }), SocketAuthorizationError);
    assert.deepEqual(fixture.sent, []);
  });
});


describe('Classified legacy VNC GUI transport', () => {
  it('supplies legacy mode only from the unmarked accepting socket for a versioned Run actor', async () => {
    const authorize = sinon.spy(async (_proof: WorkspaceGuiDeliveryRequest, mode: 'private' | 'legacy') => {
      assert.equal(mode, 'legacy'); // Actual workspace classification belongs to the owner service.
    });
    const fixture = await guiRouter({ authorize }, false), proof: WorkspaceGuiDeliveryRequest = { ...guiProof(),
      actor: { version: 1, kind: 'run', runId: guiBinding.parentRunId, providerToolCallId: 'original-call' } };
    await fixture.router.invoke(workspaceGuiInvocation(proof, { timeoutMs: 1000 }));
    sinon.assert.calledOnce(authorize); assert.equal(authorize.firstCall.args[1], 'legacy');
    assert.deepEqual(fixture.sent, [{ id: proof.commandId, action: proof.action, payload: proof.payload }]);
  });
  it('does not accept an unmarked private workspace merely because its Run actor is valid', async () => {
    const fixture = await guiRouter({ async authorize(_proof, mode) {
      if (mode !== 'private') throw new Error('Actual private workspace cannot classify as legacy');
    } }, false);
    const proof: WorkspaceGuiDeliveryRequest = { ...guiProof(),
      actor: { version: 1, kind: 'run', runId: guiBinding.parentRunId, providerToolCallId: 'original-call' } };
    await assert.rejects(fixture.router.invoke(workspaceGuiInvocation(proof, { timeoutMs: 1000 })), SocketAuthorizationError);
    assert.deepEqual(fixture.sent, []);
  });
});


it('preserves unbound ordinary legacy GUI and original journal-status delivery', async () => {
  const fixture = await guiRouter(undefined, false);
  await fixture.router.invoke({ targetId: guiBinding.workspaceId, action: 'gui_screenshot', payload: {}, timeoutMs: 1000 });
  await fixture.router.invoke({ targetId: guiBinding.workspaceId, action: 'command_status', payload: {commandId:'original'}, timeoutMs: 1000 });
  assert.deepEqual(fixture.sent.map(frame => frame.action), ['gui_screenshot', 'command_status']);
});
describe('Local GUI original no-effects control refusal', () => {
  it('uses real SQL admission for shell, file and Git refusals and refuses legacy or post-send reclassification', async () => {
    const database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await guiMetadataTable(database);
    const store = new KnexRoutedInvocationMetadataStore(database, 'workspace_routed_invocations');
    let humanHeld = true, loseResponse = false, sends = 0;
    const coordinator = new ToolInvocationCoordinator();
    const authority: WorkspaceGuiDeliveryAuthorization = { async authorize() {},
      async beginActivity() { if (humanHeld) throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict')); return true; },
      async settleActivity() {} };
    const router = new LocalSocketInvocationRouter(coordinator, 'workspace-runner', authority, () => store);
    const binding = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 2 };
    const socket: SocketWrapper = { ...createSocket('gui-original'), runId: binding.workspaceId, userId: binding.userId,
      workspaceParentRunId: binding.parentRunId, workspaceGeneration: binding.generation, workspacePrivateGui: true,
      async assertAuthorized() {}, send() { sends++; if (loseResponse) throw new Error('Original send outcome is uncertain'); } };
    await router.register(binding.workspaceId, socket);
    const examples = [
      { name: 'workspace_exec', args: { runId: 'workspace', command: 'printf denied' }, action: 'exec', payload: { command: 'printf denied' } },
      { name: 'workspace_write_file', args: { runId: 'workspace', path: 'denied', content: 'no' }, action: 'write_file', payload: { filePath: 'denied', content: 'no' } },
      { name: 'workspace_git_fetch', args: { runId: 'workspace', repoUrl: 'https://github.com/example/repo' }, action: 'git_fetch', payload: { repoUrl: 'https://github.com/example/repo' } },
    ];
    try {
      for (const item of examples) {
        const id = workspaceCommandId('parent', item.name, item.action);
        const request = { targetId: binding.workspaceId, action: item.action, payload: item.payload, timeoutMs: 1000,
          idempotencyKey: id, workspaceExpectation: binding, workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'parent', 'owner',
            { providerCallId: item.name, toolName: item.name, toolArguments: item.args, executionStatus: 'executing' }) };
        await assert.rejects(router.invoke(request), WorkspaceGuiControlNotAdmittedError);
        assert.equal((await database('workspace_routed_invocations').where({ invocationId: id }).first()).status, 'failed');
        await assert.rejects(router.invoke(request), WorkspaceGuiControlNotAdmittedError);
      }
      const legacy = { targetId: 'workspace', action: 'exec', payload: { command: 'old' }, timeoutMs: 1000,
        idempotencyKey: workspaceCommandId('parent', 'legacy', 'exec'), workspaceExpectation: binding };
      await assert.rejects(router.invoke(legacy), error => ! (error instanceof WorkspaceGuiControlNotAdmittedError));
      assert.equal(sends, 0);
      const late = { ...legacy, idempotencyKey: workspaceCommandId('parent', 'late', 'exec'), workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'parent', 'owner',
        { providerCallId: 'late', toolName: 'workspace_exec', toolArguments: { runId: 'workspace', command: 'old' }, executionStatus: 'executing' }) };
      humanHeld = false; loseResponse = true;
      await assert.rejects(router.invoke(late), /Original send outcome is uncertain/);
      humanHeld = true;
      await assert.rejects(router.invoke(late), error => !(error instanceof WorkspaceGuiControlNotAdmittedError));
      assert.equal(sends, 1);
      assert.equal((await database('workspace_routed_invocations').where({ invocationId: late.idempotencyKey }).first()).status, 'dispatched');
      const wrong = { ...legacy, idempotencyKey: workspaceCommandId('parent', 'wrong', 'exec'), payload: { command: 'changed' },
        workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'parent', 'owner', { providerCallId: 'wrong', toolName: 'workspace_exec',
          toolArguments: { runId: 'workspace', command: 'original' }, executionStatus: 'executing' }) };
      await assert.rejects(router.invoke(wrong), error => !(error instanceof WorkspaceGuiControlNotAdmittedError));
      assert.equal(sends, 1);
      const nonprivate = { ...legacy, idempotencyKey: workspaceCommandId('parent', 'legacy-route', 'exec'),
        workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'parent', 'owner', { providerCallId: 'legacy-route', toolName: 'workspace_exec',
          toolArguments: { runId: 'workspace', command: 'old' }, executionStatus: 'executing' }) };
      humanHeld = false;
      await router.register(binding.workspaceId, { ...socket, workspacePrivateGui: undefined });
      await assert.rejects(router.invoke(nonprivate), /Original send outcome is uncertain/);
      assert.equal((await database('workspace_routed_invocations').where({ invocationId: nonprivate.idempotencyKey }).first()).status, 'dispatched');
      humanHeld = true; await router.register(binding.workspaceId, socket);
      await assert.rejects(router.invoke(nonprivate), error => !(error instanceof WorkspaceGuiControlNotAdmittedError));
      assert.equal(sends, 2);
    } finally { await router.stop(); await database.destroy(); }
  });

  it('charges delayed SQL send-entry against the same absolute response deadline', async () => {
    const database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await guiMetadataTable(database);
    const store = new KnexRoutedInvocationMetadataStore(database, 'workspace_routed_invocations');
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const original = store.enterGuiActivityDispatch.bind(store);
    const enter = sinon.stub(store, 'enterGuiActivityDispatch').callsFake(async input => { clock.tick(350); return original(input); });
    const coordinator = new ToolInvocationCoordinator(), wait = sinon.spy(coordinator, 'waitFor');
    const router = new LocalSocketInvocationRouter(coordinator, 'workspace-runner', { async authorize() {}, async beginActivity() { return true; }, async settleActivity() {} }, () => store);
    const binding = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 1 };
    const socket: SocketWrapper = { ...createSocket('delayed'), runId: binding.workspaceId, userId: binding.userId,
      workspaceParentRunId: binding.parentRunId, workspaceGeneration: 1, workspacePrivateGui: true, async assertAuthorized() {},
      send(raw) { const frame = JSON.parse(raw); coordinator.settle(frame.id, true, 'done', workspaceSocketResponseScope('workspace-runner', socket)); } };
    try {
      await router.register(binding.workspaceId, socket);
      assert.equal(await router.invoke({ targetId: binding.workspaceId, action: 'exec', payload: { command: 'once' }, timeoutMs: 1000,
        idempotencyKey: workspaceCommandId('parent', 'delayed', 'exec'), workspaceExpectation: binding,
        workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'parent', 'owner', { providerCallId: 'delayed', toolName: 'workspace_exec',
          toolArguments: { runId: 'workspace', command: 'once' }, executionStatus: 'executing' }) }), 'done');
      assert.equal(wait.firstCall.args[1], 650);
    } finally { enter.restore(); wait.restore(); await router.stop(); await database.destroy(); clock.restore(); }
  });
});


async function pendingMachineRoute(persistedDeadline?: number) {
  const coordinator = new ToolInvocationCoordinator(), waitFor = sinon.spy(coordinator, 'waitFor');
  const router = new LocalSocketInvocationRouter(coordinator, 'workspace-machine');
  const connection = { machineId: randomUUID(), connectionId: randomUUID(), generation: 1 };
  let address!: MachineRouteAddress, resolve!: () => void;
  const held = new Promise<void>(done => { resolve = done; }); let first = true;
  const current = () => ({ kind: 'current-v3' as const, address, dispatchState: 'active' as const,
    handoverId: null, commitId: null, credentialEpoch: 1, assignmentGeneration: 1, expiresAt: new Date(2_000_000) });
  router.bindMachineAuthority({ resolve: async () => {
    if (first) { first = false; await held; }
    return current();
  }, assertCurrent: async () => current() });
  const begin = sinon.stub<Parameters<RoutedInvocationMetadataStore['begin']>, ReturnType<RoutedInvocationMetadataStore['begin']>>()
    .callsFake(async input => ({ created: persistedDeadline === undefined, invocationId: input.invocationId, requestHash: input.requestHash,
      status: 'pending', deadlineAt: persistedDeadline === undefined ? input.deadlineAt : new Date(persistedDeadline) }));
  router.bindMachineMetadata({ begin, update: async () => {} });
  const send = sinon.spy((text: string) => { const frame = JSON.parse(text) as { id: string };
    coordinator.settle(frame.id, true, { state: 'stopped' }, 'workspace-machine:' + connection.connectionId); });
  address = await router.prepareMachineSlot(connection, { ...createSocket(connection.connectionId), send });

  return { router, begin, send, waitFor, resolve, request: { targetId: connection.machineId, action: 'machine.operation',
    payload: { operationId: randomUUID() }, timeoutMs: 100, idempotencyKey: randomUUID(), replayOnReconnect: true } };
}
