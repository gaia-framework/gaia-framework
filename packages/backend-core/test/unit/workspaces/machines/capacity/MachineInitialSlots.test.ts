import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { MachineRoutedCurrent } from '../../../../../src/shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import { MachineHandoverSlots } from '../../../../../src/modules/workspaces/infrastructure/api/machines/MachineHandoverSlots.js';

function initialSlot() {
  const slots = new MachineHandoverSlots();
  const connection = { machineId: randomUUID(), connectionId: randomUUID(), generation: 1 };
  const address = { connection, ownerInstanceId: 'api-a', routeRegistrationId: randomUUID() };
  const sent: string[] = [];
  let live = true;
  slots.accept(connection.connectionId, { live: () => live, send: text => { sent.push(text); }, close: () => { live = false; },
    routedSocket: () => { throw new Error('unused'); },
    authorized: fence => ({ version: 3, id: randomUUID(), kind: 'machine.authorized', connection: fence,
      credential: 'synthetic-initial-credential-0000000000000000', credentialEpoch: 1,
      assignment: { machineId: connection.machineId, computerId: randomUUID(), userId: 'synthetic-owner', assignmentGeneration: 1 },
      expiresAt: new Date(Date.now() + 60_000).toISOString() }) });
  slots.prepare(address);
  const current: MachineRoutedCurrent = { kind: 'current-v3', address, dispatchState: 'active', handoverId: null,
    commitId: null, expiresAt: new Date(Date.now() + 60_000), credentialEpoch: 1, assignmentGeneration: 1 };

  return { slots, address, current, sent };
}

describe('Initial physical machine slots', () => {
  it('opens only the exact prepared route and emits the ordinary authorized frame once', () => {
    const { slots, address, current, sent } = initialSlot();
    slots.assertSolePrepared(address.connection, address);
    assert.equal(slots.current(address), false);
    assert.throws(() => slots.activateSole({ ...current, address: { ...address, routeRegistrationId: randomUUID() } }), /unavailable/);
    slots.activateSole(current);
    slots.activateSole(current);
    assert.equal(slots.current(address), true);
    assert.equal(sent.length, 1);
    assert.equal(JSON.parse(sent[0]).kind, 'machine.authorized');
  });

  it('refuses renewal authority and records closure only after actual physical close', () => {
    const { slots, address, current, sent } = initialSlot();
    assert.throws(() => slots.activateSole({ ...current, handoverId: randomUUID() }), /unavailable/);
    assert.throws(() => slots.activateSole({ ...current, commitId: randomUUID() }), /unavailable/);
    assert.throws(() => slots.activateSole({ ...current, dispatchState: 'quiescing' }), /unavailable/);
    assert.equal(sent.length, 0);
    assert.throws(() => slots.closing(address.connection.connectionId), /unavailable/);
    assert.throws(() => slots.assertClosedRoute(address), /unavailable/);
    slots.close(address);
    slots.closing(address.connection.connectionId);
    slots.assertClosedRoute(address);
    assert.throws(() => slots.assertClosedRoute({ ...address, routeRegistrationId: randomUUID() }), /unavailable/);
    slots.forget(address.connection.connectionId);
    slots.releaseClosed(address.connection.connectionId);
    assert.throws(() => slots.assertClosedRoute(address), /unavailable/);
  });
});
