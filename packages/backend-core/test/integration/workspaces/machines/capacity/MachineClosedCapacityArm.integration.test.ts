import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Knex } from 'knex';
import { MachineCapacityReconciliationSchema, type ClosedMachineCapacityChallenge } from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { KnexMachineCapacityActivationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityActivationRepository.js';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { up as pending } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as closedArms, down } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000100_add_closed_capacity_reconciliation_arms.js';

const challenges = 'workspace_machine_closed_capacity_challenges', arms = 'workspace_machine_closed_capacity_arms';
function repository(f: MachineCapacityClosedFixture, database: Knex = f.first) { return new KnexMachineCapacityActivationRepository(database); }

async function approve(f: MachineCapacityClosedFixture) {
  const operation = f.operation();
  assert(operation.kind === 'workspace.ensure');
  const profiles = new WorkspaceExecutionProfileRegistry([{
    id: 'fixture', revision: 'one', provider: 'docker', enabled: true,
    machine: { architecture: 'linux/amd64', ...operation.spec }, capabilities: {
      gui: false, durableStorage: true,
      symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine'
    }
  }], 'fixture');
  await new MachineCapacityRegistrationService(new KnexComputerRepository(f.first), profiles,
    new KnexMachineCapacityRegistrationRepository(f.first)).approvePending(f.machine.userId, {
      policyId: f.policyId,
      computerId: f.computerId, machineId: f.machine.id, assignmentGeneration: 1, expectedComputerRevision: 0,
      configDigest: 'b'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1073741824 }
    });
}

function proof(request: ClosedMachineCapacityChallenge) {
  return MachineCapacityReconciliationSchema.parse({
    version: 1, activationId: request.activationId, challenge: request.challenge,
    policy: request.policy, policyDigest: request.policyDigest, heldWriters: request.heldWriters,
    installation: {
      installationId: randomUUID(), configurationSha256: 'a'.repeat(64), bootstrapAuthoritySha256: 'b'.repeat(64),
      bootId: randomUUID(), invocationId: 'c'.repeat(32), pid: 123, processStartTicks: '456', retainedMountIdentity: 'd'.repeat(64)
    },
    protectedWorkspaceDigest: 'e'.repeat(64), operationJournalDigest: 'f'.repeat(64), admissionFenceDigest: '0'.repeat(64),
    resourceReceiptDigest: '1'.repeat(64), storageOwnerDigest: '2'.repeat(64), dockerInventoryDigest: '3'.repeat(64),
    writerBoundary: 'host-confinement-not-yet-established', admission: 'closed-prerequisites'
  });
}

describe('PostgreSQL authenticated closed native reconciliation arms (no execution authority)', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  beforeEach(async function() {
    this.timeout(30000);
    if (process.env.GAIA_RUN_MACHINE_CLOSED_CAPACITY_ARM_PG !== 'true') {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_CLOSED_CAPACITY_ARM_POSTGRES_URL, root = process.env.GAIA_MACHINE_CLOSED_CAPACITY_ARM_PROOF_ROOT;
    assert(url && root, 'Separate explicitly owned closed-arm PostgreSQL fixture required');
    fixture = new MachineCapacityClosedFixture(url);
    await fixture.start(root);
    await pending(fixture.first);
    await closedArms(fixture.first);
    assert(await fixture.first.schema.hasTable(challenges), 'Closed-arm migration omitted its challenge table');
    assert(await fixture.first.schema.hasTable(arms), 'Closed-arm migration omitted its arm table');
    await approve(fixture);
  });
  afterEach(async function() {
    const f = fixture;
    fixture = undefined;
    if (!f) return;
    try {
      if (f.directory) await writeFile(join(f.directory, 'closed-arm-sql-snapshot.json'), JSON.stringify({
        baseFixtureReady: f.ready,
        challenges: await f.first.schema.hasTable(challenges) ? await f.first(challenges).select('*') : null,
        arms: await f.first.schema.hasTable(arms) ? await f.first(arms).select('*') : null,
      }, null, 2), { mode: 0o600, flag: 'wx' });
    }
    finally { await f.retain(this.currentTest?.title ?? 'unknown', this.currentTest?.state ?? 'unknown'); }
  });
  function current() {
    assert(fixture);
    return fixture;
  }
  it('two backend instances return the same durable challenge identity', async () => {
    const f = current(), results = await Promise.all([repository(f).beginClosedReconciliation(f.machine, f.connection),
    repository(f, f.second).beginClosedReconciliation(f.machine, f.connection)]);
    assert.deepEqual(results[0], results[1]);
    assert.equal((await f.first(challenges).select('id')).length, 1);
  });
  it('retains known SQL unknown charges when the closed host snapshot observes no containers', async () => {
    const f = current();
    await f.first('workspace_machine_capacity_reservations').insert(f.hold(1));
    const request = await repository(f).beginClosedReconciliation(f.machine, f.connection), input = proof(request);
    const saved = await repository(f).retainClosedReconciliation(f.machine, f.connection, input);
    assert.equal(saved.admission, 'closed-prerequisites');
    assert.equal(saved.phase, 'armed');
    assert.equal((await f.first('workspace_machine_capacity_reservations').first()).accounting, 'held');
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
  });
  it('redelivery returns the original arm without inserting another charge or identity', async () => {
    const f = current(), owner = repository(f), request = await owner.beginClosedReconciliation(f.machine, f.connection), input = proof(request);
    const first = await owner.retainClosedReconciliation(f.machine, f.connection, input);
    const second = await repository(f, f.second).retainClosedReconciliation(f.machine, f.connection, input);
    assert.deepEqual(second, first);
    assert.equal((await f.first(arms).select('id')).length, 1);
    assert.equal(await f.first('workspace_machine_capacity_reservations').first(), undefined);
  });
  it('omitted SQL holds and a changed nonce are refused before arm publication', async () => {
    const f = current();
    await f.first('workspace_machine_capacity_reservations').insert(f.hold(1));
    const request = await repository(f).beginClosedReconciliation(f.machine, f.connection), input = proof(request);
    await assert.rejects(repository(f).retainClosedReconciliation(f.machine, f.connection, { ...input, heldWriters: [] }));
    await assert.rejects(repository(f).retainClosedReconciliation(f.machine, f.connection, { ...input, challenge: '0'.repeat(64) }));
    assert.equal(await f.first(arms).first(), undefined);
  });
  it('a held set changing after challenge capture cannot be silently omitted or refreshed', async () => {
    const f = current(), request = await repository(f).beginClosedReconciliation(f.machine, f.connection);
    await f.first('workspace_machine_capacity_reservations').insert(f.hold(1));
    await assert.rejects(repository(f).retainClosedReconciliation(f.machine, f.connection, proof(request)));
    await assert.rejects(repository(f).beginClosedReconciliation(f.machine, f.connection));
    assert.equal((await f.first(challenges).select('id')).length, 1);
  });
  it('wrong credential epoch and expired actual SQL session cannot obtain an arm', async () => {
    const f = current(), request = await repository(f).beginClosedReconciliation(f.machine, f.connection);
    await assert.rejects(repository(f).retainClosedReconciliation({ ...f.machine, credentialEpoch: 2 }, f.connection, proof(request)));
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: new Date(Date.now() - 1000) });
    await assert.rejects(repository(f).retainClosedReconciliation(f.machine, f.connection, proof(request)));
    assert.equal(await f.first(arms).first(), undefined);
  });
  it('an insertion/commit refusal publishes no arm and preserves the original challenge and holds', async () => {
    const f = current(), request = await repository(f).beginClosedReconciliation(f.machine, f.connection);
    await f.first.schema.alterTable(arms, table => table.check('false', {}, 'synthetic_closed_arm_failure'));
    await assert.rejects(repository(f).retainClosedReconciliation(f.machine, f.connection, proof(request)), /synthetic_closed_arm_failure/);
    assert.equal(await f.first(arms).first(), undefined);
    assert.equal((await f.first(challenges).select('id')).length, 1);
  });
  it('a deferred commit failure is propagated before an arm can leave the SQL owner', async () => {
    const f = current(), request = await repository(f).beginClosedReconciliation(f.machine, f.connection);
    await f.first.raw(`CREATE FUNCTION fail_closed_arm_commit() RETURNS trigger LANGUAGE plpgsql AS $fixture$
      BEGIN RAISE EXCEPTION 'synthetic deferred closed arm commit refusal'; END; $fixture$`);
    await f.first.raw(`CREATE CONSTRAINT TRIGGER fail_closed_arm_commit AFTER INSERT ON ??
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_closed_arm_commit()`, [arms]);
    await assert.rejects(repository(f).retainClosedReconciliation(f.machine, f.connection, proof(request)), /synthetic deferred closed arm commit refusal/);
    assert.equal(await f.first(arms).first(), undefined);
  });
  it('actual connection expiry while waiting on the policy row refuses after the lock is released', async () => {
    const f = current(), request = await repository(f).beginClosedReconciliation(f.machine, f.connection);
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId })
      .update({ expiresAt: f.first.raw("clock_timestamp() + interval '500 milliseconds'") });
    const holder = await f.first.transaction();
    let finish!: () => void;
    const entered = new Promise<void>(resolve => { finish = resolve; });
    let workerPid = 0;
    await holder('workspace_machine_capacity_policies').where({ id: f.policyId }).forUpdate().first();
    const work = f.second.transaction(async worker => {
      workerPid = Number((await worker.raw('select pg_backend_pid() as pid')).rows[0].pid);
      finish();
      return repository(f, worker).retainClosedReconciliation(f.machine, f.connection, proof(request));
    }).then(() => {
      finish();
      return { rejected: false };
    }, error => {
      finish();
      return { rejected: true, error };
    });
    try {
      await entered;
      assert(workerPid > 0, 'Owned worker must obtain its actual backend PID');
      const deadline = Date.now() + 3000;
      let blocked = false;
      while (!blocked && Date.now() < deadline) {
        const row = (await holder.raw('select pg_blocking_pids(?) as blockers, pg_backend_pid() as holder', [workerPid])).rows[0];
        if (row.blockers.length) {
          blocked = true;
          f.locks.push({ holderPid: Number(row.holder), blockedPid: workerPid, blockers: row.blockers });
        }
        else await new Promise<void>(resolve => setTimeout(resolve, 5));
      }
      assert(blocked, 'Owned policy row must actually block the other backend');
      while ((await holder.raw('select "expiresAt" <= clock_timestamp() as expired from workspace_machine_connections where "connectionId" = ?',
        [f.connection.connectionId])).rows[0].expired !== true) {
        assert(Date.now() < deadline, 'Owned SQL session must actually expire');
        await new Promise<void>(resolve => setTimeout(resolve, 5));
      }
      await holder.commit();
      assert.equal((await work).rejected, true);
      assert.equal(await f.first(arms).first(), undefined);
    } finally {
      if (!holder.isCompleted()) await holder.rollback();
      await work;
    }
  });
  it('raw SQL updates, truncate, and migration rollback cannot discard retained closed history', async () => {
    const f = current(), request = await repository(f).beginClosedReconciliation(f.machine, f.connection);
    await repository(f).retainClosedReconciliation(f.machine, f.connection, proof(request));
    await assert.rejects(f.first(arms).where({ id: request.activationId }).update({ admission: 'open' }));
    await assert.rejects(f.first.raw('TRUNCATE ??', [arms]));
    await assert.rejects(down(f.first), /retained closed capacity/);
  });
  it('actual wider claim metadata is not wire identity and cannot override the current SQL expiry guard', async () => {
    const f = current(), carrier = f.connection, before = JSON.stringify(carrier),
      expected = { ...connectionKey(carrier), credentialEpoch: f.machine.credentialEpoch };
    assert(Reflect.has(carrier, 'createdAt') && Reflect.has(carrier, 'expiresAt') && Reflect.has(carrier, 'assignmentGeneration'));
    const owner = repository(f), request = await owner.beginClosedReconciliation(f.machine, carrier);
    assert.deepEqual(request.initialConnection, expected);
    assert.deepEqual(Object.keys(request.initialConnection), ['machineId', 'connectionId', 'generation', 'credentialEpoch']);
    const saved = await owner.retainClosedReconciliation(f.machine, carrier, proof(request));
    assert(saved.phase === 'armed');
    assert.deepEqual(saved.arm.connection, expected);
    assert.deepEqual(Object.keys(saved.arm.connection), ['machineId', 'connectionId', 'generation', 'credentialEpoch']);
    assert.equal(JSON.stringify(carrier), before);
    assert.equal(f.connection, carrier);
    assert.equal(await f.first('workspace_machine_capacity_reservations').first(), undefined);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    await f.first('workspace_machine_connections').where(connectionKey(carrier)).update({ expiresAt: new Date(Date.now() - 1000) });
    await assert.rejects(owner.beginClosedReconciliation(f.machine, carrier));
    await assert.rejects(owner.retainClosedReconciliation(f.machine, carrier, proof(request)));
    assert.equal(JSON.stringify(carrier), before, 'Caller-held lease metadata is unchanged and cannot authorize the expired actual SQL row');
  });

});

import { connectionKey } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/MachineConnectionAuthority.js';
