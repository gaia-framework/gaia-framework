import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import express from 'express';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineProof } from '@gaia-framework/workspace-machine-protocol';
import { up as initial } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines, down as removeMachines } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as enrollmentArchitecture, down as removeEnrollmentArchitecture } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000100_bind_machine_enrollment_architecture.js';
import { KnexComputerRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineIdentityRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexMachineIdentityRepository.js';
import { MachineAuthenticationService } from '../../../../src/modules/workspaces/application/services/machines/MachineAuthenticationService.js';
import { Ed25519MachineProofVerifier } from '../../../../src/modules/workspaces/infrastructure/security/machines/Ed25519MachineProofVerifier.js';
import type { MachineChallenge } from '../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import { MachineAdministrationController } from '../../../../src/modules/workspaces/infrastructure/api/machines/MachineAdministrationController.js';
import { MachineAdministrationRouter } from '../../../../src/modules/workspaces/infrastructure/api/machines/MachineAdministrationRouter.js';
import { AdminAuthorizationMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AdminAuthorizationMiddlewareImpl.js';

describe('Machine authority with persisted enrollment, credentials and revocation', () => {
  let knex: Knex, repository: KnexMachineIdentityRepository, service: MachineAuthenticationService, computerRepository: KnexComputerRepository;
  let now: Date;
  let directory: string;
  let schema: string | undefined;
  const postgresUrl = process.env.GAIA_MACHINE_AUTHORITY_POSTGRES_URL;
  const audience = 'wss://machine-fixture.example/workspace-machines/connect';

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-machine-identity-'));
    if (postgresUrl) {
      const url = new URL(postgresUrl);
      assert(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/gaia_machine_authority', 'Machine tests require the isolated local database');
      schema = `machine_${randomUUID().replaceAll('-', '')}`;
      knex = createKnex({ client: 'pg', connection: postgresUrl, searchPath: [schema] });
      await knex.raw('create schema ??', [schema]);
    } else knex = createKnex({ client: 'better-sqlite3', connection: { filename: join(directory, 'authority.sqlite') }, useNullAsDefault: true });
    await initial(knex);
    await durable(knex);
    await placement(knex);
    await computers(knex);
    await machines(knex);
    await enrollmentArchitecture(knex);
    computerRepository = new KnexComputerRepository(knex);
    repository = new KnexMachineIdentityRepository(knex);
    now = new Date('2026-10-23T20:00:00.000Z');
    service = new MachineAuthenticationService(repository, computerRepository, {
      async assertEnrollmentAllowed(computer) {
        assert.equal(computer.placement.profileId, 'machine-fixture');
      }
    }, new Ed25519MachineProofVerifier(), { audience, enrollmentSeconds: 60, credentialSeconds: 30 }, () => now);
  });
  afterEach(async function() {
    const proof = {
      computers: await knex('workspace_computers').select('*'),
      enrollments: await knex('workspace_machine_enrollments').select('*'), machines: await knex('workspace_execution_machines').select('*')
    };
    await writeFile(join(directory, 'authority-proof.json'), JSON.stringify(proof, null, 2));
    if (schema && this.currentTest?.state !== 'failed') await knex.raw('drop schema ?? cascade', [schema]);
    if (schema && this.currentTest?.state === 'failed') console.log(JSON.stringify({ retainedMachineSchema: schema }));
    await knex.destroy();
    const receipt = {
      kind: 'machine-identity-receipt', directory, database: schema ? 'postgres' : 'sqlite',
      status: this.currentTest?.state === 'passed' ? 'PASS' : 'FAILED', terminalAt: new Date().toISOString()
    };
    await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify(receipt));
  });

  const key = () => {
    const keys = generateKeyPairSync('ed25519');
    return { privateKey: keys.privateKey, publicKey: keys.publicKey.export({ format: 'jwk' }).x! };
  };
  const challenge = (): MachineChallenge => ({ nonce: randomBytes(32).toString('hex'), audience, expiresAt: new Date(now.getTime() + 15_000) });
  async function computer(userId = 'alice') {
    return computerRepository.create({
      id: randomUUID(), userId, name: 'Machine fixture', status: 'stopped',
      placement: { profileId: 'machine-fixture', profileRevision: 'one', provider: 'docker' }, revision: 0, assignmentGeneration: 0,
      createdAt: now, updatedAt: now
    });
  }
  function auth(keys: ReturnType<typeof key>, machineId: string, proof: MachineChallenge, purpose: 'enroll' | 'authenticate' | 'rotate', extra = {}) {
    return {
      machineId, publicKey: keys.publicKey, nonce: proof.nonce,
      signature: sign(null, machineProof({ purpose, audience: proof.audience, nonce: proof.nonce, machineId, publicKey: keys.publicKey, ...extra }), keys.privateKey).toString('base64url')
    };
  }
  async function enroll(userId = 'alice') {
    const location = await computer(userId), keys = key(), machineId = randomUUID();
    const token = await service.createEnrollment('operator', userId, location.id), proof = challenge();
    const input = {
      ...auth(keys, machineId, proof, 'enroll', { enrollmentTokenHash: createHash('sha256').update(token.enrollmentToken).digest('hex') }),
      enrollmentToken: token.enrollmentToken, architecture: 'linux/amd64' as const, agentVersion: 'fixture-1'
    };
    return { location, keys, input, proof, grant: await service.enroll(input, proof) };
  }

  it('rejects invalid security policy with a bounded error that excludes URL credentials', () => {
    const policy = { audience, enrollmentSeconds: 60, credentialSeconds: 30 };
    for (const invalid of [{ ...policy, audience: 'INVALID_PRIVATE_POLICY' }, { ...policy, audience: 'wss://PRIVATE_USER:PRIVATE_PASSWORD@fixture.example/path' },
    { ...policy, audience: 'http://fixture.example/path' }, { ...policy, enrollmentSeconds: 601 }, { ...policy, credentialSeconds: 0 }]) {
      assert.throws(() => new MachineAuthenticationService(repository, computerRepository, { async assertEnrollmentAllowed() { } },
        new Ed25519MachineProofVerifier(), invalid), error => error instanceof Error && error.message === 'Invalid machine security policy');
    }
  });

  it('exercises operator-only HTTP enrollment and revocation without accepting user host specifications', async () => {
    const fixture = await enroll(), nextComputer = await computer();
    const app = express();
    app.use(express.json());
    app.use('/machine-administration', new MachineAdministrationRouter(new MachineAdministrationController(service), {
      authenticate(req, res, next) {
        const role = req.header('authorization');
        if (!['admin', 'owner', 'user'].includes(role ?? '')) {
          res.sendStatus(401);
          return;
        }
        Object.assign(req, { userId: `${role}-fixture`, user: { role } });
        next();
      },
    }, new AdminAuthorizationMiddlewareImpl()).router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const endpoint = `http://127.0.0.1:${address.port}/machine-administration`;
    const request = (path: string, role: string, body: unknown) => fetch(`${endpoint}${path}`, {
      method: 'POST', headers: { authorization: role, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      const input = { userId: 'alice', computerId: nextComputer.id };
      assert.equal((await request('/enrollments', '', input)).status, 401);
      assert.equal((await request('/enrollments', 'user', input)).status, 403);
      assert.equal((await request('/enrollments', 'admin', { ...input, hostPath: '/etc', dockerSocket: '/var/run/docker.sock' })).status, 400);
      assert.equal((await request('/enrollments', 'owner', { ...input, userId: 'bob' })).status, 409);
      const result = await request('/enrollments', 'admin', input);
      assert.equal(result.status, 201);
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const enrollment = await result.json() as { id: string; enrollmentToken: string };
      const row = await knex('workspace_machine_enrollments').where({ id: enrollment.id }).first();
      assert.equal(row.operatorUserId, 'admin-fixture');
      assert.equal(row.tokenHash, createHash('sha256').update(enrollment.enrollmentToken).digest('hex'));
      assert(!JSON.stringify(row).includes(enrollment.enrollmentToken));
      assert.equal((await request(`/${fixture.grant.machine.id}/revocation`, 'user', {})).status, 403);
      const revocation = await request(`/${fixture.grant.machine.id}/revocation`, 'owner', {});
      assert.equal(revocation.status, 200);
      assert.equal(revocation.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await revocation.json(), { status: 'revoked', writerFenced: false });
      await assert.rejects(service.authorizeCredential(fixture.grant.machine.id, 1, fixture.grant.credential), /rejected/);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });

  it('consumes a hashed one-use enrollment and persists only hashed credentials', async () => {
    const fixture = await enroll();
    assert.equal(fixture.grant.machine.userId, 'alice');
    assert.equal(fixture.grant.machine.computerId, fixture.location.id);
    assert.equal(fixture.grant.machine.assignmentGeneration, 1);
    const stored = JSON.stringify(await knex('workspace_machine_enrollments').select('*'));
    const credentials = JSON.stringify(await knex('workspace_machine_credentials').select('*'));
    assert(!stored.includes(fixture.input.enrollmentToken));
    assert(!credentials.includes(fixture.grant.credential));
    await assert.rejects(service.enroll(fixture.input, fixture.proof), /rejected/);
    assert.equal(Number((await knex('workspace_execution_machines').count({ count: '*' }).first())?.count), 1);
    await assert.rejects(removeMachines(knex), /persisted machine authority/);
  });

  it('refuses the wrong machine architecture without consuming its enrollment or assignment', async () => {
    const constrained = new MachineAuthenticationService(repository, computerRepository, {
      async assertEnrollmentAllowed() { return { architecture: 'linux/amd64' as const }; },
    }, new Ed25519MachineProofVerifier(), { audience, enrollmentSeconds: 60, credentialSeconds: 30 }, () => now);
    const location = await computer(), keys = key(), machineId = randomUUID();
    const token = await constrained.createEnrollment('operator', 'alice', location.id), proof = challenge();
    const input = {
      ...auth(keys, machineId, proof, 'enroll', { enrollmentTokenHash: createHash('sha256').update(token.enrollmentToken).digest('hex') }),
      enrollmentToken: token.enrollmentToken, architecture: 'linux/arm64' as const, agentVersion: 'fixture-1'
    };
    await assert.rejects(constrained.enroll(input, proof), /rejected/);
    const rejected = {
      token: await knex('workspace_machine_enrollments').where({ id: token.id }).first(),
      computer: await computerRepository.findOwned(location.id, 'alice'), machines: await knex('workspace_execution_machines').select('*')
    };
    assert.equal(rejected.token.usedAt, null);
    assert.equal(rejected.computer?.assignmentGeneration, 0);
    assert.equal(rejected.machines.length, 0);
    const accepted = await constrained.enroll({ ...input, architecture: 'linux/amd64' }, proof);
    assert.equal(accepted.machine.architecture, 'linux/amd64');
    await writeFile(join(directory, 'architecture-proof.json'), JSON.stringify({ rejected, accepted: accepted.machine }, null, 2));
    await assert.rejects(removeEnrollmentArchitecture(knex), /persisted machine enrollment architecture/);
  });

  it('rejects expired enrollment, forged proofs, mismatched challenge and another owner', async () => {
    const location = await computer(), keys = key(), machineId = randomUUID();
    await assert.rejects(service.createEnrollment('operator', 'bob', location.id), /rejected/);
    const token = await service.createEnrollment('operator', 'alice', location.id);
    const proof = challenge();
    const input = {
      ...auth(keys, machineId, proof, 'enroll', { enrollmentTokenHash: createHash('sha256').update(token.enrollmentToken).digest('hex') }),
      enrollmentToken: token.enrollmentToken, architecture: 'linux/amd64' as const, agentVersion: 'fixture-1'
    };
    await assert.rejects(service.enroll({ ...input, signature: 'a'.repeat(86) }, proof), /rejected/);
    await assert.rejects(service.enroll(input, { ...proof, nonce: 'f'.repeat(64) }), /rejected/);
    now = new Date(now.getTime() + 61_000);
    const fresh = challenge();
    await assert.rejects(service.enroll({
      ...input, ...auth(keys, machineId, fresh, 'enroll', {
        enrollmentTokenHash: createHash('sha256').update(token.enrollmentToken).digest('hex')
      })
    }, fresh), /rejected/);
    assert.equal(Number((await knex('workspace_execution_machines').count({ count: '*' }).first())?.count), 0);
  });

  it('atomically assigns only one machine when the same enrollment is consumed concurrently', async () => {
    const location = await computer();
    const token = await service.createEnrollment('operator', 'alice', location.id);
    const attempts = [key(), key()].map(keys => {
      const proof = challenge();
      return service.enroll({
        ...auth(keys, randomUUID(), proof, 'enroll', {
          enrollmentTokenHash: createHash('sha256').update(token.enrollmentToken).digest('hex')
        }),
        enrollmentToken: token.enrollmentToken, architecture: 'linux/amd64', agentVersion: 'fixture'
      }, proof);
    });
    const results = await Promise.allSettled(attempts);
    assert.equal(results.filter(value => value.status === 'fulfilled').length, 1);
    assert.equal(Number((await knex('workspace_execution_machines').count({ count: '*' }).first())?.count), 1);
    assert.equal((await computerRepository.findOwned(location.id, 'alice'))?.assignmentGeneration, 1);
  });

  it('expires credentials and refuses using another machine credential', async () => {
    const alice = await enroll(), bob = await enroll('bob');
    assert.equal((await service.authorizeCredential(alice.grant.machine.id, 1, alice.grant.credential)).userId, 'alice');
    await assert.rejects(service.authorizeCredential(bob.grant.machine.id, 1, alice.grant.credential), /rejected/);
    now = new Date(now.getTime() + 31_000);
    await assert.rejects(service.authorizeCredential(alice.grant.machine.id, 1, alice.grant.credential), /rejected/);
    const proof = challenge();
    const renewed = await service.authenticate(auth(alice.keys, alice.grant.machine.id, proof, 'authenticate'), proof);
    assert.notEqual(renewed.credential, alice.grant.credential);
    assert.equal((await service.authorizeCredential(renewed.machine.id, 1, renewed.credential)).id, renewed.machine.id);
  });

  it('rotates only with both key proofs and invalidates the entire prior credential epoch', async () => {
    const fixture = await enroll(), replacement = key(), proof = challenge();
    const input = auth(fixture.keys, fixture.grant.machine.id, proof, 'rotate', { newPublicKey: replacement.publicKey });
    const newSignature = sign(null, machineProof({
      purpose: 'rotate', audience, nonce: proof.nonce,
      machineId: input.machineId, publicKey: input.publicKey, newPublicKey: replacement.publicKey
    }), replacement.privateKey).toString('base64url');
    await assert.rejects(service.rotate({ ...input, newPublicKey: replacement.publicKey, newSignature: 'a'.repeat(86) }, proof), /rejected/);
    const rotated = await service.rotate({ ...input, newPublicKey: replacement.publicKey, newSignature }, proof);
    assert.equal(rotated.machine.credentialEpoch, 2);
    assert.equal(rotated.machine.assignmentGeneration, 1);
    await assert.rejects(service.authorizeCredential(rotated.machine.id, 1, fixture.grant.credential), /rejected/);
    const fresh = challenge();
    await assert.rejects(service.authenticate(auth(fixture.keys, rotated.machine.id, fresh, 'authenticate'), fresh), /rejected/);
    assert.equal((await service.authenticate(auth(replacement, rotated.machine.id, fresh, 'authenticate'), fresh)).machine.publicKey, replacement.publicKey);
  });

  it('revokes authority without treating revocation as confirmation that the writer stopped', async () => {
    const fixture = await enroll();
    await service.revoke(fixture.grant.machine.id, 'operator');
    await service.revoke(fixture.grant.machine.id, 'operator');
    await assert.rejects(service.authorizeCredential(fixture.grant.machine.id, 1, fixture.grant.credential), /rejected/);
    const proof = challenge();
    await assert.rejects(service.authenticate(auth(fixture.keys, fixture.grant.machine.id, proof, 'authenticate'), proof), /rejected/);
    assert.equal((await computerRepository.findOwned(fixture.location.id, 'alice'))?.status, 'recovery_required');
    await knex('workspace_computers').where({ id: fixture.location.id }).update({ status: 'stopped' });
    await assert.rejects(service.createEnrollment('operator', 'alice', fixture.location.id), /writer fencing/);
    assert.equal(Number((await knex('workspace_machine_identity_events').count({ count: '*' }).first())?.count), 2);
  });
});
