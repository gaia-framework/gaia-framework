import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MachineOperationRoutingHarness } from './support/MachineOperationRoutingHarness.js';

const suite = process.env.GAIA_RUN_MACHINE_OPERATION_ROUTING === 'true' ? describe : describe.skip;
suite('Persisted machine operations through authenticated Linux WSS and local routing', function() {
  this.timeout(240_000);
  const fixture = new MachineOperationRoutingHarness();
  let failed = true;
  before(async () => {
    await fixture.start();
    failed = false;
  });
  afterEach(function() { failed ||= this.currentTest?.state === 'failed'; });
  after(async () => fixture.close(!failed));

  it('retrieves protected authority at the authenticated socket owner while routing only accepted IDs', async () => {
    const operation = fixture.operation(), authority = fixture.authority();
    await fixture.worker.prepare(operation, fixture.lifecycleLease, authority);
    const result = await fixture.deliver(operation);
    assert.equal(result.operationId, operation.id);
    assert.equal(result.state, 'outcome_unknown');
    const row = await fixture.knex('workspace_machine_operations').where({ id: operation.id }).first();
    assert.equal(row.state, 'outcome_unknown');
    assert(row.protectedAuthority.startsWith('gcm1.'));
    assert(!JSON.stringify(row).includes(authority.token));
    assert(!fixture.encoded.join('').includes(authority.token));
    assert.deepEqual(await fixture.readState(`fixture-authorities/${operation.id}.json`), {
      workspaceId: fixture.workspaceId, generation: 1, received: true
    });
    await writeFile(join(fixture.directory, 'persisted-routing-proof.json'), JSON.stringify({
      operation,
      row, received: result, authorityReceived: true, encoded: fixture.encoded
    }, null, 2));
  });

  it('resolves independent delivery IDs for one accepted lifecycle identity and does not repeat its effect after restart', async () => {
    const operation = fixture.operation();
    await fixture.worker.prepare(operation, fixture.lifecycleLease, fixture.authority());
    const results = await Promise.all([fixture.deliver(operation), fixture.deliver(operation)]);
    assert(results.every(result => result.state === 'outcome_unknown'));
    await fixture.restartAgent();
    assert.equal((await fixture.deliver(operation)).state, 'outcome_unknown');
    assert.deepEqual(await fixture.readState(`fixture-effects/${operation.id}.effect.json`), { count: 1 });
    const receipt = await fixture.readState(`operations/${operation.id}.json`);
    assert(!JSON.stringify(receipt).includes('PRIVATE_ROUTED_RUN_'));
    await writeFile(join(fixture.directory, 'reconciliation-proof.json'), JSON.stringify({ operation, receipt, effect: { count: 1 } }, null, 2));
  });

  it('rejects unaccepted and unrestricted routed requests and excludes credential material from the captured frames', async () => {
    const operation = fixture.operation();
    await assert.rejects(fixture.deliver(operation), /delivery failed/i);
    await assert.rejects(fixture.router.invoke({
      targetId: fixture.machineId, action: 'root.shell', payload: { operationId: operation.id },
      timeoutMs: 1000, idempotencyKey: operation.id
    }), /delivery failed/i);
    const allFrames = fixture.encoded.join('');
    for (const forbidden of ['PRIVATE_ROUTED_RUN_', 'refreshToken', 'enrollmentToken', 'protectedAuthority']) assert(!allFrames.includes(forbidden));
    const stored = await readFile(join(fixture.directory, 'persisted-routing-proof.json'), 'utf8');
    assert(!stored.includes('PRIVATE_ROUTED_RUN_'));
  });

  it('does not deliver a prepared operation after its SQL lifecycle lease expires', async () => {
    const operation = fixture.operation();
    await fixture.worker.prepare(operation, fixture.lifecycleLease, fixture.authority());
    await fixture.knex('workspace_runs').where({ id: fixture.workspaceId }).update({ lifecycleLeaseExpiresAt: new Date(Date.now() - 1000) });
    await assert.rejects(fixture.deliver(operation), /delivery failed/i);
    assert.equal((await fixture.knex('workspace_machine_operations').where({ id: operation.id }).first('state')).state, 'prepared');
    await assert.rejects(fixture.readState(`operations/${operation.id}.json`), /ENOENT/);
    await assert.rejects(fixture.readState(`fixture-effects/${operation.id}.effect.json`), /ENOENT/);
    await writeFile(join(fixture.directory, 'expired-lifecycle-proof.json'), JSON.stringify({
      operationId: operation.id,
      workspaceId: fixture.workspaceId, state: 'prepared', delivered: false, agentReceiptAbsent: true, effectAbsent: true
    }, null, 2));
  });
});
