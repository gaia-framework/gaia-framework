import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import { MachineGatewaySocketHarness, waitFor } from '../support/MachineGatewaySocketHarness.js';

describe('Authenticated machine dispatch snapshot (loopback component only)', () => {
  let fixture: MachineGatewaySocketHarness, connectionId: string;
  const sandbox = sinon.createSandbox();
  beforeEach(async () => {
    fixture = new MachineGatewaySocketHarness();
    connectionId = '';
    await fixture.start({ async connected(_machine, id) { connectionId = id; } });
  });
  afterEach(async function() {
    sandbox.restore();
    await fixture.close(this.currentTest?.state === 'passed');
  });

  it('returns only the authenticated current fence and copies it instead of exposing mutable session state', async () => {
    const { grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const captured = await fixture.gateway.currentDispatchAuthority(fixture.machineId, connectionId);
    assert.equal(captured.machine.id, fixture.machineId);
    assert.equal(captured.connection.connectionId, connectionId);
    const head = await fixture.persistenceForAssertions('workspace_machine_connection_heads').where({ machineId: fixture.machineId }).first();
    assert.equal(captured.connection.generation, head.generation);
    assert(!JSON.stringify(captured).includes(grant.credential));
    captured.connection.generation++;
    assert.equal((await fixture.gateway.currentDispatchAuthority(fixture.machineId, connectionId)).connection.generation, head.generation);
  });

  it('refuses replacement during awaited SQL authentication before returning the old dispatch snapshot', async () => {
    await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const old = connectionId;
    const original = fixture.connections.assertCurrent.bind(fixture.connections);
    let entered = false, release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    sandbox.stub(fixture.connections, 'assertCurrent').callsFake(async (machine, fence) => {
      await original(machine, fence);
      entered = true;
      await barrier;
    });
    const captured = assert.rejects(fixture.gateway.currentDispatchAuthority(fixture.machineId, old))
      .then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
    const failures: unknown[] = [];
    let outcome: Awaited<typeof captured>;
    try {
      await waitFor(() => entered);
      await fixture.authorize();
      await waitFor(() => connectionId !== old);
    } catch (error) {
      failures.push(error);
    } finally {
      release();
      outcome = await captured;
    }
    if (!outcome.ok) failures.push(outcome.error);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Dispatch snapshot race retained failures');
    await assert.rejects(fixture.gateway.currentDispatchAuthority(randomUUID(), connectionId));
  });
});
