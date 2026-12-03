import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import type { Knex } from 'knex';
import type { InitialOwnerCandidate } from '../../../../src/modules/user/domain/models/OwnerBootstrap.js';

export interface RetainedMachineRunInput { json: string; sha256: string }
type Row = Record<string, unknown>;

/** Synthetic original-logical-owner account plus selected public bindings; never a backup restore. */
export async function registerRetainedMachineRun(input: {
  retained: RetainedMachineRunInput; explicitlyEnabled: boolean; db: Knex; directory: string; image: string; environment: Record<string, string>;
}): Promise<{ id: string; machineId: string }> {
  assert.equal(input.explicitlyEnabled, true);
  assert(process.send, 'Retained registration requires its isolated acceptance parent');
  assert.match(input.retained.sha256, /^[a-f0-9]{64}$/);
  assert.equal(createHash('sha256').update(input.retained.json).digest('hex'), input.retained.sha256);
  const { machine, computer } = retainedBindings(input.retained.json);
  await assertPlacement(computer, input.image);
  await migrateIsolatedDatabase(input.directory);
  assert.equal(Number((await input.db('users').count('* as count').first())?.count), 0);
  const ownerId = String(machine.userId);
  await seedSyntheticOriginalOwner(input.db, ownerId, input.environment);
  await input.db.transaction(async trx => {
    assert.equal(Number((await trx('workspace_execution_machines').count('* as count').first())?.count), 0);
    await trx('workspace_computers').insert(computer);
    await trx('workspace_execution_machines').insert(machine);
  });
  await writeFile(join(input.directory, 'retained-registration.json'), JSON.stringify({
    kind: 'SYNTHETIC_ORIGINAL_LOGICAL_OWNER_AND_PUBLIC_BINDINGS', restoredDatabase: false,
    restoredUserCredentials: false, registrationSha256: input.retained.sha256,
    ownerId, machine, computer, enrollmentTokenCreated: false,
  }, null, 2), { mode: 0o600 });

  return { id: String(computer.id), machineId: String(machine.id) };
}

function retainedBindings(text: string): { machine: Row; computer: Row } {
  const rows = JSON.parse(text) as Record<string, Row[]>;
  assert.equal(rows.workspace_execution_machines?.length, 1);
  assert.equal(rows.workspace_computers?.length, 1);
  assert.equal(rows.workspace_runs?.length, 0);
  const machine = rows.workspace_execution_machines[0], computer = rows.workspace_computers[0];
  for (const id of [machine.id, machine.userId, computer.id]) assert.match(String(id), /^[a-f0-9-]{36}$/);
  assert.equal(machine.computerId, computer.id);
  assert.equal(machine.userId, computer.userId);
  assert.equal(machine.status, 'enrolled');
  assert.equal(machine.revokedAt, null);
  assert.equal(machine.assignmentGeneration, computer.assignmentGeneration);
  assert(Number(machine.credentialEpoch) >= 2 && typeof machine.publicKey === 'string');
  assert.equal(machine.architecture, 'linux/amd64');
  assert.notEqual(computer.status, 'deleted');

  return { machine, computer };
}

async function assertPlacement(computer: Row, image: string): Promise<void> {
  const { createConfigService } = await import(new URL('../../../../build/src/config/config.js', import.meta.url).href);
  const { createWorkspaceExecutionProfiles } = await import(new URL('../../../../build/src/modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js', import.meta.url).href);
  const config = createConfigService({
    'workspace-execution': {
      defaultProfile: 'native-vm', profiles: {
        'native-vm': {
          provider: 'docker', machine: {
            architecture: 'linux/amd64', supervisorImage: image,
            workloadImage: image, cpuMillis: 1000, memoryBytes: 536_870_912
          },
        }
      }
    }
  });
  assert.equal(typeof computer.placement, 'string');
  createWorkspaceExecutionProfiles(config).resolvePlacement(JSON.parse(String(computer.placement)));
}

async function seedSyntheticOriginalOwner(db: Knex, ownerId: string, env: Record<string, string>): Promise<void> {
  const { OwnerBootstrapRepositoryImpl } = await import(new URL('../../../../build/src/modules/user/infrastructure/persistence/repositories/OwnerBootstrapRepositoryImpl.js', import.meta.url).href);
  const now = new Date(), email = env.INITIAL_OWNER_EMAIL, password = env.INITIAL_OWNER_PASSWORD;
  assert(email && password);
  const candidate: InitialOwnerCandidate = {
    user: {
      id: ownerId, email, name: 'Synthetic original logical owner', type: 'user', role: 'owner',
      status: 'active', createdAt: now, updatedAt: now, stateVersion: 0, authSessionVersion: 0
    },
    identity: {
      id: randomUUID(), userId: ownerId, provider: 'email', providerNamespace: 'global',
      providerUserId: email, email, passwordHash: await bcrypt.hash(password, 10), verifiedAt: now, createdAt: now, updatedAt: now
    }, password,
  };
  const repository = new OwnerBootstrapRepositoryImpl(db, {
    email: true, msentra: false, apple: false, google: false,
    passkey: { enabled: false, allowedAaguids: null }
  });
  assert.deepEqual(await repository.bootstrap(candidate), { status: 'created', userId: ownerId });
}

async function migrateIsolatedDatabase(directory: string): Promise<void> {
  const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
  const output = await open(join(directory, 'retained-registration-migrations.log'), 'wx', 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['apps/backend/build/commands/migrate.js'], {
        cwd: root, env: process.env, stdio: ['ignore', output.fd, output.fd], windowsHide: true,
      });
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error('Retained fixture migrations timed out'));
      }, 120_000);
      child.once('error', error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('exit', code => {
        clearTimeout(timeout);
        code === 0 ? resolve() : reject(new Error('Retained fixture migrations failed'));
      });
    });
  } finally { await output.close(); }
}
