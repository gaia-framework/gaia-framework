import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CapacityChallengeHeaderSchema, NativeInitialArmDispositionRequestSchema, NativeInitialArmDispositionSchema,
  nativeInitialDispositionDigest, nativeInitialPhaseDigest, activeCapacityHeldSetDigest, activeCapacityValueDigest,
  activeCapacityNativeBoundaryDigest, nativeCapacityReadyData, MachineCapacityPolicySchema,
  OriginalNativeCapacityRetirementSchema,
  type NativeInitialArmDispositionRequest, type NativeInitialArmDisposition
} from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineIdentityRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexMachineIdentityRepository.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexMachineCapacityActivationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityActivationRepository.js';
import { KnexPendingMachineCapacityIntentRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexPendingMachineCapacityIntentRepository.js';
import { KnexWorkspaceMachineOperationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexWorkspaceMachineOperationRepository.js';
import { AesWorkspaceMachineAuthorityProtector } from '../../../../../src/modules/workspaces/infrastructure/security/machines/AesWorkspaceMachineAuthorityProtector.js';
import { KnexMachineInitialArmDispositionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineInitialArmDispositionRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import type { WorkspaceExecutionProfile } from '../../../../../src/shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { nativeInitialDispositionExample, nativeInitialDispositionRequestExample }
  from '../../../../../src/modules/workspaces/infrastructure/api/computers/openapi/NativeInitialDispositionExamples.openapi.js';
import { up as pending } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as reports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';
import { up as prepared } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261027000100_add_prepared_capacity_final_intents.js';
import { up as arms } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000100_add_closed_capacity_reconciliation_arms.js';
import { up as active } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261101000100_add_active_machine_capacity_generations.js';
import { up as recovery, down as undoRecovery } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261113000100_add_initial_native_arm_dispositions.js';

/** Synthetic native phase data exercise real PostgreSQL owners. No native or physical closure qualification is claimed. */
describe('PostgreSQL expired initial native arm owner disposition', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  let request: NativeInitialArmDispositionRequest, profile: WorkspaceExecutionProfile;
  const completion = { selectionSha256: '1'.repeat(64), serviceSha256: '2'.repeat(64), localCompletionSha256: '3'.repeat(64) };
  beforeEach(async function() {
    this.timeout(30000);
    if (process.env.GAIA_RUN_MACHINE_ACTIVE_CAPACITY_PG !== 'true') {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_ACTIVE_CAPACITY_POSTGRES_URL, root = process.env.GAIA_MACHINE_ACTIVE_CAPACITY_PROOF_ROOT;
    assert(url && root, 'Explicit separate owned PostgreSQL URL and proof root required');
    const f = new MachineCapacityClosedFixture(url);
    fixture = f;
    await f.start(root);
    for (const migrate of [reports, pending, prepared, arms, active, recovery]) await migrate(f.first);
    const operation = f.operation();
    assert(operation.kind === 'workspace.ensure');
    profile = {
      id: 'fixture', revision: 'one', provider: 'docker', enabled: true, machine: { architecture: 'linux/amd64', ...operation.spec },
      capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' }
    };
    await new MachineCapacityRegistrationService(new KnexComputerRepository(f.first), new WorkspaceExecutionProfileRegistry([profile], profile.id),
      new KnexMachineCapacityRegistrationRepository(f.first)).approvePending(f.machine.userId, {
        policyId: f.policyId,
        computerId: f.computerId, machineId: f.machine.id, assignmentGeneration: 1, expectedComputerRevision: 0,
        configDigest: 'b'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1073741824 }
      });
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({ status: 'deleted' });
    await f.first('workspace_computers').where({ id: f.computerId }).update({ status: 'stopped' });
    await stageRoute(f);
    const row = await f.first('workspace_machine_capacity_policies').where({ id: f.policyId }).first();
    const policy = MachineCapacityPolicySchema.parse(typeof row.policy === 'string' ? JSON.parse(row.policy) : row.policy);
    const original = nativeInitialDispositionExample.original;
    const header = CapacityChallengeHeaderSchema.parse({
      ...original.header, activationId: randomUUID(), policy,
      policyDigest: (await new KnexMachineCapacityRegistrationRepository(f.first).findPendingHandoff(f.machine, f.connection))!.policyDigest,
      heldSetSha256: activeCapacityHeldSetDigest([]), current: {
        ...original.header.current, assignment: policy.assignment,
        connectionId: f.connection.connectionId, connectionGeneration: f.connection.generation,
        routeOwnerInstanceId: 'synthetic-recovery-api', routeRegistrationId: routeRegistration,
        deadlineUtc: new Date(Date.now() - 1000).toISOString()
      }
    });
    await f.first('workspace_machine_capacity_active_challenges').insert({
      id: header.activationId, ...policy.assignment,
      activationGeneration: 1, connectionId: f.connection.connectionId, connectionGeneration: f.connection.generation,
      credentialEpoch: f.machine.credentialEpoch, header: JSON.stringify(header), heldWriters: '[]', createdAt: new Date()
    });
    const headerSha256 = nativeInitialPhaseDigest({
      version: 1, profile: 'gaia-original-native-capacity-phase-v1',
      kind: 'header', activationId: header.activationId, header
    });
    const arm = {
      ...original.arm, activationId: header.activationId, headerSha256, heldSetSha256: header.heldSetSha256,
      nativeBirth: {
        ...original.arm.nativeBirth, configDigest: policy.configDigest,
        cgroup: { ...original.arm.nativeBirth.cgroup, memoryMax: String(policy.total.memoryBytes) }
      }
    };
    request = NativeInitialArmDispositionRequestSchema.parse({
      ...nativeInitialDispositionRequestExample,
      recoveryId: randomUUID(), machineId: f.machine.id, expectedComputerRevision: 0, nextPolicyId: randomUUID(),
      previous: { ...nativeInitialDispositionRequestExample.previous, configDigest: policy.configDigest },
      original: { activationId: header.activationId, headerSha256, arm }
    });
    await new KnexMachineConnectionRepository(f.first).disconnect(f.connection);
  });
  afterEach(async function() {
    const f = fixture;
    fixture = undefined;
    if (!f) return;
    try {
      if (await f.first.schema.hasTable('workspace_machine_native_initial_dispositions')) await writeFile(join(f.directory, 'initial-arm-disposition-public.json'), JSON.stringify({
        dispositions: await f.first('workspace_machine_native_initial_dispositions').select('*'),
        completions: await f.first('workspace_machine_native_initial_completions').select('*'),
        nativeAuthorityQualified: false, sourceComponentOnly: true
      }, null, 2), { flag: 'wx' });
    } finally { await f.retain(this.currentTest?.fullTitle() ?? 'initial native disposition', this.currentTest?.state ?? 'unknown'); }
  });
  function current() {
    assert(fixture);
    return fixture;
  }
  function repository(second = false) {
    const f = current();
    return new KnexMachineInitialArmDispositionRepository(second ? f.second : f.first);
  }
  function approve(second = false) {
    const f = current();
    return repository(second).approveOwned(f.machine.userId, f.computerId, request, profile);
  }
  let routeRegistration = '';
  async function stageRoute(f: MachineCapacityClosedFixture) {
    const hash = randomBytes(32).toString('hex'), now = new Date(), expiresAt = new Date(Date.now() + 120000);
    assert.equal(await new KnexMachineIdentityRepository(f.first).issueCredential({
      machineId: f.machine.id,
      epoch: f.machine.credentialEpoch, hash, now, expiresAt
    }), true);
    const credential = await f.first('workspace_machine_credentials').where({ tokenHash: hash }).first('id');
    assert(credential);
    routeRegistration = randomUUID();
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({
      protocolVersion: 3,
      credentialId: credential.id, routeOwnerInstanceId: 'synthetic-recovery-api', routeRegistrationId: routeRegistration, expiresAt
    });
  }
  async function reconnect() {
    const f = current(), connectionId = randomUUID(), hash = randomBytes(32).toString('hex');
    const now = new Date(), expiresAt = new Date(Date.now() + 120000);
    assert.equal(await new KnexMachineIdentityRepository(f.first).issueCredential({
      machineId: f.machine.id,
      epoch: f.machine.credentialEpoch, hash, now, expiresAt
    }), true);
    const owner = new KnexMachineConnectionRepository(f.first, {
      assertSolePrepared(fence, address) {
        assert.equal(fence.connectionId, connectionId);
        assert.deepEqual(address.connection, fence);
      }
    }); // Controlled physical-port witness: this suite qualifies SQL serialization only.
    const fence = await owner.proposeNativeRoute(f.machine, connectionId);
    const address = { connection: fence, ownerInstanceId: 'synthetic-recovery-api', routeRegistrationId: randomUUID() };
    await owner.claimNativeRoute(f.machine, fence, expiresAt, hash, address);
    f.connection = fence;
    return fence;
  }
  function oldCommittedRow(approved: NativeInitialArmDisposition) {
    const header = approved.original.header, ready = nativeCapacityReadyData(header, approved.original.arm, approved.original.armSha256);
    const boundary = activeCapacityNativeBoundaryDigest(ready.originalNativeBirth), now = new Date().toISOString();
    const commit = {
      version: 1, profile: 'gaia-sql-committed-native-capacity-v1',
      reference: {
        version: 1, activationId: header.activationId, activationGeneration: 1,
        policyDigest: header.policyDigest, nativeBoundaryDigest: boundary
      }, heldSetRevision: header.heldSetRevision,
      heldSetSha256: header.heldSetSha256, current: header.current, nativeReadySha256: activeCapacityValueDigest(ready), committedAt: now
    };
    return {
      activationId: header.activationId, ...approved.assignment, activationGeneration: 1,
      policyId: header.policy.id, policyRevision: 1, policyDigest: header.policyDigest, nativeBoundaryDigest: boundary,
      state: 'committed', nativeReady: JSON.stringify(ready), committedActivation: JSON.stringify(commit),
      nativeActiveReceipt: null, nativeActiveSha256: null, publicationId: null, currentRoute: null, createdAt: now, updatedAt: now
    };
  }

  it('retains exact arm provenance and prior history; two backend instances return the same immutable approval', async () => {
    const f = current(), before = await f.first('workspace_machine_capacity_registrations').first();
    const original = await approve();
    assert.deepEqual(NativeInitialArmDispositionSchema.parse(original).original.arm, request.original.arm);
    assert.deepEqual(await approve(true), original);
    assert.equal(original.original.armSha256, nativeInitialPhaseDigest(request.original.arm));
    assert.deepEqual(await f.first('workspace_machine_capacity_registrations').first(), before);
    assert.equal((await f.first('workspace_machine_capacity_active_challenges').select('id')).length, 1);
    assert.equal(await f.first('workspace_machine_capacity_active_generations').first(), undefined);
    await assert.rejects(f.first('workspace_machine_native_initial_dispositions').where({ id: original.recoveryId }).update({ requestSha256: 'f'.repeat(64) }));
    await assert.rejects(undoRecovery(f.first));
  });
  it('refuses foreign owner, changed arm/body, live original connection and a nonstopped Computer without writing a disposition', async () => {
    const f = current();
    await assert.rejects(repository().approveOwned('foreign-owner', f.computerId, request, profile));
    await assert.rejects(repository().approveOwned(f.machine.userId, f.computerId,
      { ...request, original: { ...request.original, headerSha256: '0'.repeat(64) } }, profile));
    await f.first('workspace_computers').where({ id: f.computerId }).update({ status: 'ready' });
    await assert.rejects(approve());
    await f.first('workspace_computers').where({ id: f.computerId }).update({ status: 'stopped' });
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ closedAt: null });
    await assert.rejects(approve());
    assert.equal(await f.first('workspace_machine_native_initial_dispositions').first(), undefined);
  });
  it('keeps pending delivery and late old READY closed until exact authenticated completion; completion CAS is immutable and idempotent', async () => {
    const f = current(), originalConnection = f.connection, approved = await approve();
    await reconnect();
    assert.deepEqual(await repository(true).forConnection(f.machine, f.connection, approved.recoveryId), approved);
    await assert.rejects(new KnexMachineCapacityRegistrationRepository(f.second).findPendingHandoff(f.machine, f.connection));
    const lateReady = {
      version: 1, profile: 'gaia-original-native-capacity-ready-v1', activationId: approved.original.activationId,
      challenge: approved.original.header.challenge, heldSetRevision: approved.original.header.heldSetRevision,
      heldSetSha256: approved.original.header.heldSetSha256, nativeBoundaryDigest: 'a'.repeat(64),
      completeWriterInventorySha256: approved.original.arm.completeWriterInventorySha256, protectedSourceSha256: approved.original.arm.protectedSourceSha256,
      originalNativeBirth: approved.original.arm.nativeBirth, originalDurableArmSha256: approved.original.armSha256
    };
    await assert.rejects(new KnexMachineCapacityActivationRepository(f.second).commitActiveReconciliation(f.machine, originalConnection,
      lateReady as Parameters<KnexMachineCapacityActivationRepository['commitActiveReconciliation']>[2]));
    const digest = nativeInitialDispositionDigest(approved);
    await assert.rejects(repository().complete(f.machine, f.connection, approved.recoveryId, 'f'.repeat(64), completion));
    await repository().complete(f.machine, f.connection, approved.recoveryId, digest, completion);
    assert.deepEqual(await repository(true).complete(f.machine, f.connection, approved.recoveryId, digest, completion), completion);
    await assert.rejects(repository(true).complete(f.machine, f.connection, approved.recoveryId, digest, { ...completion, localCompletionSha256: '4'.repeat(64) }));
    const handoff = await new KnexMachineCapacityRegistrationRepository(f.second).findPendingHandoff(f.machine, f.connection);
    assert(handoff);
    assert.deepEqual(handoff.initialDisposition, approved);
    assert.deepEqual(handoff.policy, approved.nextPolicy);
    assert.equal((await f.first('workspace_machine_capacity_policies').select('id')).length, 2);
    assert.equal((await f.first('workspace_machine_native_initial_completions').select('recoveryId')).length, 1);
    await assert.rejects(f.second('workspace_machine_capacity_active_generations').insert(oldCommittedRow(approved)), /Disposed initial activation cannot commit/);
    await assert.rejects(f.first('workspace_machine_capacity_registrations').where({ computerId: f.computerId }).update({ approval: JSON.stringify({ forged: true }) }));
    await assert.rejects(new KnexMachineCapacityActivationRepository(f.second).commitActiveReconciliation(f.machine, f.connection,
      lateReady as Parameters<KnexMachineCapacityActivationRepository['commitActiveReconciliation']>[2]));
  });
  it('serializes concurrent owner approvals and refuses substituted body after another backend commits', async () => {
    const results = await Promise.allSettled([approve(), approve(true)]);
    assert(results.every(result => result.status === 'fulfilled'));
    const f = current();
    assert.equal((await f.first('workspace_machine_native_initial_dispositions').select('id')).length, 1);
    await assert.rejects(repository(true).approveOwned(f.machine.userId, f.computerId,
      { ...request, next: { ...request.next, configurationSha256: '0'.repeat(64) } }, profile));
    await assert.rejects(repository(true).approveOwned(f.machine.userId, f.computerId, {
      ...request,
      original: {
        ...request.original, arm: {
          ...request.original.arm,
          nativeBirth: { ...request.original.arm.nativeBirth, service: { ...request.original.arm.nativeBirth.service, startTicks: '999999' } }
        }
      }
    }, profile));
  });
  it('refuses current revision, assignment and SQL writer changes; neither instance can complete under a changed owner binding', async () => {
    const f = current();
    await f.first('workspace_computers').where({ id: f.computerId }).update({ revision: 1 });
    await assert.rejects(approve());
    await f.first('workspace_computers').where({ id: f.computerId }).update({ revision: 0 });
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({ status: 'starting' });
    await assert.rejects(approve(true));
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({ status: 'deleted' });
    const approved = await approve();
    await reconnect();
    await f.first('workspace_computers').where({ id: f.computerId }).update({ revision: 1 });
    await assert.rejects(repository(true).complete(f.machine, f.connection, approved.recoveryId, nativeInitialDispositionDigest(approved), completion));
    assert.equal(await f.first('workspace_machine_native_initial_completions').first(), undefined);
    await f.first('workspace_computers').where({ id: f.computerId }).update({ revision: 0, assignmentGeneration: 2 });
    await assert.rejects(repository().forConnection(f.machine, f.connection, approved.recoveryId));
    assert.equal((await f.first('workspace_machine_capacity_registrations').first()).id, approved.priorPolicy.id);
  });
  it('rolls back completion without registration CAS and refuses SQL commit racing an owner disposition', async () => {
    const f = current(), approved = await approve();
    await reconnect();
    await assert.rejects(f.second('workspace_machine_native_initial_completions').insert({
      recoveryId: approved.recoveryId,
      dispositionSha256: nativeInitialDispositionDigest(approved), completion: JSON.stringify(completion),
      connection: JSON.stringify(f.connection), createdAt: new Date()
    }), /exact atomic replacement/);
    assert.equal(await f.first('workspace_machine_native_initial_completions').first(), undefined);
    const results = await Promise.allSettled([
      repository().complete(f.machine, f.connection, approved.recoveryId, nativeInitialDispositionDigest(approved), completion),
      f.second('workspace_machine_capacity_active_generations').insert(oldCommittedRow(approved)),
    ]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    assert.equal(await f.first('workspace_machine_capacity_active_generations').first(), undefined);
  });
  it('publishes the exact completed replacement pair, passes readiness and owner query, holds unknown ensure until real terminal retirement, and refuses extra policy history', async () => {
    const f = current(), approved = await approve();
    await reconnect();
    await repository(true).complete(f.machine, f.connection, approved.recoveryId, nativeInitialDispositionDigest(approved), completion);
    const native = new KnexMachineCapacityActivationRepository(f.first), packet = await native.beginActiveReconciliation(f.machine, f.connection);
    assert.deepEqual(packet.header.policy, approved.nextPolicy);
    const arm = {
      ...approved.original.arm, activationId: packet.header.activationId,
      headerSha256: nativeInitialPhaseDigest({
        version: 1, profile: 'gaia-original-native-capacity-phase-v1', kind: 'header',
        activationId: packet.header.activationId, header: packet.header
      }),
      nativeBirth: {
        ...approved.original.arm.nativeBirth, policySha256: approved.next.nativePolicySha256,
        configDigest: approved.next.configDigest, configurationSha256: approved.next.configurationSha256
      }
    };
    const ready = nativeCapacityReadyData(packet.header, arm, nativeInitialPhaseDigest(arm));
    const commit = await native.commitActiveReconciliation(f.machine, f.connection, ready);
    const active = {
      version: 1 as const, profile: 'gaia-original-native-capacity-active-v1' as const, reference: commit.reference,
      committedActivationSha256: activeCapacityValueDigest(commit), nativeBoundaryDigest: commit.reference.nativeBoundaryDigest,
      originalDurableActiveSha256: '4'.repeat(64)
    };
    await native.publishNativeActive(f.machine, f.connection, active);
    await new KnexMachineCapacityActivationRepository(f.second).publishNativeActive(f.machine, f.connection, active);
    await new KnexMachineConnectionRepository(f.first).observe(f.machine, f.connection,
      { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
    await f.first('workspace_computers').where({ id: f.computerId }).update({ status: 'ready' });
    const computer = await new KnexComputerRepository(f.first).findOwned(f.computerId, f.machine.userId);
    assert(computer);
    assert.equal(await native.assertNativeReady(computer, profile, f.machine, f.connection), true);
    const reader = new KnexMachineCapacityRegistrationRepository(f.second);
    const projected = await reader.inspectOwnedStatus(f.computerId, f.machine.userId);
    assert(projected);
    assert.equal(projected.status, 'active');
    assert.equal(projected.policy?.id, approved.nextPolicy.id);
    assert.equal(projected.activationGeneration, 2);
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({ status: 'starting', lifecycleLeaseExpiresAt: new Date(Date.now() + 120000) });
    const operation = f.operation();
    assert(operation.kind === 'workspace.ensure');
    const protector = new AesWorkspaceMachineAuthorityProtector(Buffer.alloc(32, 42));
    const intents = new KnexPendingMachineCapacityIntentRepository(f.first, protector, protector);
    const accepted = await intents.prepareActiveEnsure({
      operationId: randomUUID(), computerId: f.computerId, workspaceId: f.workspaceId,
      userId: f.machine.userId, workspaceGeneration: 1, profileId: profile.id, profileRevision: profile.revision, spec: operation.spec,
      lease: f.lease, authority: {
        workspaceId: f.workspaceId, generation: 1, token: 'SYNTHETIC_ACCESS'.repeat(3), refreshToken: 'SYNTHETIC_REFRESH'.repeat(3),
        expiresAt: new Date(Date.now() + 120000).toISOString(), httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner'
      }
    });
    const commands = new KnexWorkspaceMachineOperationRepository(f.first);
    await commands.observeActive(f.machine, {
      operationId: accepted.operation.id, requestDigest: accepted.operation.requestDigest,
      state: 'outcome_unknown', code: 'internal_error'
    }, f.connection);
    assert.equal((await f.first('workspace_machine_capacity_reservations').first()).accounting, 'held');
    assert.equal((await reader.inspectOwnedStatus(f.computerId, f.machine.userId))!.held.generations, '1');
    const stop = await intents.prepareActiveRetirement({
      operationId: randomUUID(), computerId: f.computerId, workspaceId: f.workspaceId,
      userId: f.machine.userId, workspaceGeneration: 1, lease: f.lease, kind: 'workspace.stop', fenceThroughGeneration: 1
    });
    assert(stop.operation.kind !== 'workspace.ensure');
    const proof = OriginalNativeCapacityRetirementSchema.parse({
      version: 1, profile: 'gaia-original-active-capacity-retirement-v1',
      operationId: stop.operation.id, requestDigest: stop.operation.requestDigest, reference: stop.operation.activation,
      binding: stop.operation.binding, fenceThroughGeneration: 1, targets: stop.operation.retirements,
      admissionReceiptSha256: '5'.repeat(64), resourceReceiptSha256: '6'.repeat(64), cgroupEmptyScopes: [], acceptedLifetimesSettledSha256: '7'.repeat(64)
    });
    const observation = { operationId: stop.operation.id, requestDigest: stop.operation.requestDigest, state: 'stopped' as const, code: 'ok' as const, retirement: proof };
    await assert.rejects(commands.observeActive(f.machine, { ...observation, retirement: { ...proof, targets: [] } }, f.connection));
    assert.equal((await f.first('workspace_machine_capacity_reservations').first()).accounting, 'held');
    await commands.observeActive(f.machine, observation, f.connection);
    await new KnexWorkspaceMachineOperationRepository(f.second).observeActive(f.machine, observation, f.connection);
    assert.equal((await reader.inspectOwnedStatus(f.computerId, f.machine.userId))!.held.generations, '0');
    // Normal owner Start advances the Computer revision while preserving the original immutable approval.
    // A new grant must get the same handoff using the COMPLETE original lifecycle, never revision drift alone.
    const previousConnection = f.connection;
    await f.first('workspace_computers').where({ id: f.computerId }).update({ revision: 1 });
    await new KnexMachineConnectionRepository(f.first).disconnect(previousConnection);
    await reconnect();
    await assert.rejects(reader.findPendingHandoff(f.machine, f.connection));
    const startId = randomUUID(), now = new Date();
    await f.first('workspace_computer_operations').insert({
      id: startId, computerId: f.computerId, userId: f.machine.userId,
      action: 'start', requestDigest: createHash('sha256').update(JSON.stringify({ userId: f.machine.userId, id: f.computerId, action: 'start' })).digest('hex'),
      status: 'pending', expectedRevision: 1, createdAt: now, updatedAt: now
    });
    await assert.rejects(reader.preparePendingHandoff(f.machine, f.connection));
    await f.first('workspace_computer_operations').where({ id: startId }).update({ status: 'succeeded' });
    const offered = await reader.findPendingHandoff(f.machine, f.connection);
    assert(offered);
    assert.deepEqual(offered.policy, approved.nextPolicy);
    assert.deepEqual(await new KnexMachineCapacityRegistrationRepository(f.first).preparePendingHandoff(f.machine, f.connection), offered);
    await assert.rejects(reader.findPendingHandoff(f.machine, previousConnection));
    await assert.rejects(reader.capturePendingLegacyHolds(f.machine, f.connection), /Pending machine capacity/);
    const connected = await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).first('expiresAt');
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: new Date(Date.now() - 1000) });
    await assert.rejects(reader.findPendingHandoff(f.machine, f.connection));
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: connected.expiresAt });
    const next = await native.beginActiveReconciliation(f.machine, f.connection);
    const nextArm = {
      ...arm, activationId: next.header.activationId, headerSha256: nativeInitialPhaseDigest({
        version: 1,
        profile: 'gaia-original-native-capacity-phase-v1', kind: 'header', activationId: next.header.activationId, header: next.header
      })
    };
    const nextCommit = await native.commitActiveReconciliation(f.machine, f.connection,
      nativeCapacityReadyData(next.header, nextArm, nativeInitialPhaseDigest(nextArm)));
    await native.publishNativeActive(f.machine, f.connection, {
      ...active, reference: nextCommit.reference,
      committedActivationSha256: activeCapacityValueDigest(nextCommit), nativeBoundaryDigest: nextCommit.reference.nativeBoundaryDigest
    });
    // Gateway performs this SAME-current-publication read before its activate-published ACK and on heartbeat.
    assert.deepEqual(await reader.findPendingHandoff(f.machine, f.connection), offered);
    assert.deepEqual(await reader.preparePendingHandoff(f.machine, f.connection), offered);
    await new KnexMachineConnectionRepository(f.first).observe(f.machine, f.connection, { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
    const startedComputer = await new KnexComputerRepository(f.first).findOwned(f.computerId, f.machine.userId);
    assert(startedComputer);
    assert.equal(await native.assertNativeReady(startedComputer, profile, f.machine, f.connection), true);
    assert.equal((await reader.inspectOwnedStatus(f.computerId, f.machine.userId))!.activationGeneration, 3);
    await assert.rejects(f.first('workspace_machine_capacity_policies').where({ id: approved.priorPolicy.id }).update({ digest: 'f'.repeat(64) }));
    await f.first('workspace_machine_capacity_policies').insert(f.policy(2));
    await assert.rejects(native.assertNativeReady(startedComputer, profile, f.machine, f.connection));
    assert.equal((await reader.inspectOwnedStatus(f.computerId, f.machine.userId))!.status, 'reconciliation-required');
  });
});
