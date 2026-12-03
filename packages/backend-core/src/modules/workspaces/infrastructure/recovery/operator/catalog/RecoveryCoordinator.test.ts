import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  RecoveryCoordinator,
  RECOVERY_COMPONENTS,
  digest,
  requireRecovery,
  type RecoveryBackupRecord,
  type RecoveryCapturePlan,
  type RecoveryRestorePlan,
  type RecoveryCatalog,
  type RecoverySession,
  type RecoveryRecordReference,
  type RecoveryAuthentication
} from './RecoveryCoordinator.js';
import { RecoveryCatalogFiles } from './RecoveryCatalogFiles.js';
import { materializeRecoveryFileSet } from '../bundle/RecoveryFileSet.js';
import { verifyRecoveryBundleWithDigest } from '../bundle/RecoveryBundle.js';

/** Only the deployment exclusion/apply/authentication ports are synthetic; crypto/staging/FD checks are real. */
async function fixture(durable = false) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-recovery-coordinator-'));
  const catalogDirectory = join(directory, 'external-catalog'),
    stageDirectory = join(directory, 'stage'),
    restoredDirectory = join(directory, 'restored');
  await mkdir(catalogDirectory, { mode: 0o700 });
  await mkdir(stageDirectory, { mode: 0o700 });
  await mkdir(restoredDirectory, { mode: 0o700 });
  const plan: RecoveryCapturePlan = {
    operationId: randomUUID(),
    identity: { backupId: randomUUID(), machineId: randomUUID(), computerId: randomUUID(), assignmentGeneration: 4 },
    cut: { id: randomUUID(), authoritySha256: 'a'.repeat(64) },
    applicationVersion: '5.8.0',
    machineProtocolVersion: '1',
    prerequisites: [{ name: 'full-deployment-cut-and-global-prerequisites', evidenceSha256: 'b'.repeat(64) }],
    keyRecoveryReference: 'synthetic-escrow-reference',
    machinePublicKeySha256: 'c'.repeat(64),
    bundlePath: join(directory, 'backup.gaia-recovery')
  };
  const components = {
    'machine-data': '',
    'application-database': '',
    'redis-data': '',
    'backend-config': '',
    'blob-data': ''
  };
  for (const name of RECOVERY_COMPONENTS) {
    components[name] = join(directory, name + '.source');
    await writeFile(components[name], 'original-' + name, { mode: 0o600, flag: 'wx' });
  }
  const calls: string[] = [],
    memory = memoryCatalog(calls);
  const catalog: RecoveryCatalog = durable ? new RecoveryCatalogFiles(catalogDirectory) : memory;
  const key = randomBytes(32);
  let admitted = false,
    excluded = true;
  const session: RecoverySession = {
    async assertExcluded() {
      calls.push('excluded');
      requireRecovery(excluded, 'Original writers are no longer excluded');
    },
    async validatePrerequisites() {
      calls.push('prerequisites');
    },
    async capture() {
      calls.push('capture');
      return { capturedAt: '2026-10-27T12:00:00.000Z', components };
    },
    async apply(restore, manifest, files) {
      calls.push('apply');
      assert.equal(admitted, false);
      assert.equal(manifest.backupId, plan.identity.backupId);
      assert.equal(restore.destinations.length, 5);
      assert.equal(files.size, 5);
      for (const name of RECOVERY_COMPONENTS) assert.equal(await files.get(name)!.readFile('utf8'), 'original-' + name);
    },
    async reconcile() {
      calls.push('reconcile');
      return 'd'.repeat(64);
    },
    async authenticate(restore, reconciliationSha256) {
      calls.push('authenticate');
      assert.equal(admitted, false);
      return {
        ...restore.identity,
        recipientId: restore.recipientId,
        machinePublicKeySha256: restore.machinePublicKeySha256,
        reconciliationSha256,
        authenticationSha256: 'e'.repeat(64),
        renewalSha256: 'f'.repeat(64)
      };
    },
    async admit(_restore, authorization) {
      calls.push('admit');
      assert.match(authorization.sha256, /^[a-f0-9]{64}$/);
      admitted = true;
    },
    async close() {
      calls.push('close');
    }
  };
  const platform = {
    async acquire(_plan: RecoveryCapturePlan, intent: RecoveryRecordReference) {
      calls.push('acquire');
      assert.match(intent.sha256, /^[a-f0-9]{64}$/);
      return session;
    }
  };
  const keys = {
    async withRecoveredKey<T>(reference: string, use: (bytes: Uint8Array) => Promise<T>): Promise<T> {
      calls.push('key');
      assert.equal(reference, plan.keyRecoveryReference);
      return use(key);
    }
  };
  const owner = new RecoveryCoordinator(platform, catalog, keys);
  async function captured(): Promise<RecoveryRestorePlan> {
    const record = await owner.capture(plan);
    calls.length = 0;
    return {
      ...plan,
      operationId: randomUUID(),
      bundleSha256: record.bundleSha256,
      stagingParent: stageDirectory,
      recipientId: randomUUID(),
      destinations: RECOVERY_COMPONENTS.map((component) => ({
        component,
        targetReference: join(restoredDirectory, component + '.capture'),
        approvalSha256: '1'.repeat(64)
      }))
    };
  }

  return {
    directory,
    catalogDirectory,
    stageDirectory,
    restoredDirectory,
    plan,
    calls,
    catalog,
    memory,
    owner,
    session,
    keys,
    key,
    platform,
    captured,
    admitted: () => admitted,
    loseExclusion: () => {
      excluded = false;
    }
  };
}

function memoryCatalog(calls: string[]): RecoveryCatalog & { records: Map<string, RecoveryBackupRecord> } {
  const records = new Map<string, RecoveryBackupRecord>(),
    consumed = new Set<string>(),
    phases = new Set<string>();
  return {
    records,
    async prepareCapture(plan) {
      calls.push('capture-intent');
      requireRecovery(!consumed.has(plan.identity.backupId), 'Capture consumed');
      consumed.add(plan.identity.backupId);
      return ref(plan);
    },
    async completeCapture(record) {
      calls.push('capture-ready');
      records.set(record.plan.identity.backupId, structuredClone(record));
      return ref(record);
    },
    async claimRestore(plan) {
      calls.push('claim');
      const record = records.get(plan.identity.backupId);
      requireRecovery(record !== undefined && !phases.has('claim-' + plan.identity.backupId), 'Restore consumed');
      phases.add('claim-' + plan.identity.backupId);
      return structuredClone(record);
    },
    async checkpoint(operation, phase, value) {
      calls.push(phase);
      const name = operation + phase;
      requireRecovery(!phases.has(name), 'Phase consumed');
      phases.add(name);
      return ref(value);
    },
    async retire() {
      calls.push('retire');
    }
  };
}

function ref(value: unknown): RecoveryRecordReference {
  return { path: '/synthetic-external-record', sha256: digest(value) };
}
const linux = { skip: process.platform !== 'linux' };

test('capture makes a consistent sealed record only after repeated exclusion and keeps admission closed', async () => {
  const f = await fixture();
  const record = await f.owner.capture(f.plan);
  assert.equal(f.admitted(), false);
  assert.deepEqual(
    record.manifest.components.map((row) => row.name),
    RECOVERY_COMPONENTS
  );
  assert.equal(f.calls[0], 'capture-intent');
  assert.equal(f.calls.at(-1), 'close');
  assert(f.calls.indexOf('capture') > f.calls.indexOf('excluded'));
  assert(f.calls.lastIndexOf('excluded') < f.calls.indexOf('capture-ready'));
  assert.equal((await readFile(f.plan.bundlePath)).includes(Buffer.from('original-machine-data')), false);
});

test('verified digest is the exact authenticated envelope and preserves the existing manifest', async () => {
  const f = await fixture();
  const record = await f.owner.capture(f.plan);
  const verified = await verifyRecoveryBundleWithDigest({
    path: f.plan.bundlePath,
    expected: f.plan.identity,
    key: f.key
  });
  assert.deepEqual(verified.manifest, record.manifest);
  assert.equal(
    verified.sha256,
    createHash('sha256')
      .update(await readFile(f.plan.bundlePath))
      .digest('hex')
  );
});

test('loss of exclusion during capture leaves intent, refuses publication and never creates a ready catalog row', async () => {
  const f = await fixture();
  const original = f.session.capture;
  f.session.capture = async (plan) => {
    const captured = await original(plan);
    f.loseExclusion();
    return captured;
  };
  await assert.rejects(f.owner.capture(f.plan), /no longer excluded/);
  assert.equal(f.memory.records.size, 0);
  assert.equal(f.admitted(), false);
  assert.equal(f.calls.includes('key'), false);
  assert.equal(f.calls.at(-1), 'close');
});

test('missing escrow key cannot produce a ready backup or resume writers', async () => {
  const f = await fixture();
  f.keys.withRecoveredKey = async () => {
    throw new Error('synthetic key unavailable');
  };
  await assert.rejects(f.owner.capture(f.plan), /key unavailable/);
  assert.equal(f.memory.records.size, 0);
  assert.equal(f.admitted(), false);
  assert.equal(f.calls.at(-1), 'close');
});

test('capture identity is one use even after an interrupted capture', async () => {
  const f = await fixture();
  f.session.capture = async () => {
    throw new Error('interrupted cut');
  };
  await assert.rejects(f.owner.capture(f.plan), /interrupted cut/);
  f.calls.length = 0;
  await assert.rejects(f.owner.capture(f.plan), /consumed/);
  assert.deepEqual(f.calls, ['capture-intent']);
});

test('restore refuses duplicate or missing destinations before claiming or acquiring a deployment', async () => {
  const f = await fixture();
  const restore = await f.captured();
  restore.destinations[1] = restore.destinations[0];
  await assert.rejects(f.owner.restore(restore), /destination/);
  assert.deepEqual(f.calls, []);
});

test('catalog capture binding cannot be changed to a new key, compatibility version or cut', async () => {
  for (const change of [
    (plan: RecoveryRestorePlan) => {
      plan.keyRecoveryReference = 'foreign';
    },
    (plan: RecoveryRestorePlan) => {
      plan.applicationVersion = '6.0.0';
    },
    (plan: RecoveryRestorePlan) => {
      plan.cut.authoritySha256 = '2'.repeat(64);
    }
  ]) {
    const f = await fixture();
    const restore = await f.captured();
    change(restore);
    await assert.rejects(f.owner.restore(restore), /differs from external catalog/);
    assert.equal(f.calls.includes('acquire'), false);
  }
});

test('platform receives copies and cannot mutate the capture or key binding across awaits', async () => {
  const f = await fixture();
  const original = f.platform.acquire;
  f.platform.acquire = async (plan, intent) => {
    plan.keyRecoveryReference = 'mutated';
    return original(plan, intent);
  };
  const record = await f.owner.capture(f.plan);
  assert.equal(record.plan.keyRecoveryReference, 'synthetic-escrow-reference');
  assert.equal(f.plan.keyRecoveryReference, 'synthetic-escrow-reference');
});

test(
  'Linux restore applies the five original captures and persists retirement and authorization before admission',
  linux,
  async () => {
    const f = await fixture(true);
    const restore = await f.captured();
    const inspect = f.session.apply;
    f.session.apply = async (plan, manifest, files) => {
      await inspect(plan, manifest, files);
      await materializeRecoveryFileSet(f.restoredDirectory, plan.destinations, manifest, files);
    };
    f.session.reconcile = async () => {
      f.calls.push('reconcile');
      for (const component of RECOVERY_COMPONENTS) {
        assert.equal(
          await readFile(join(f.restoredDirectory, component + '.capture'), 'utf8'),
          'original-' + component
        );
      }
      return 'd'.repeat(64);
    };
    const admit = f.session.admit;
    f.session.admit = async (plan, authorization) => {
      assert((await readdir(f.catalogDirectory)).includes('retired-' + plan.identity.backupId + '.json'));
      const raw = await readFile(authorization.path),
        record: unknown = JSON.parse(raw.toString('utf8'));
      assert.equal(createHash('sha256').update(raw).digest('hex'), authorization.sha256);
      assert(
        record !== null && typeof record === 'object' && 'phase' in record && record.phase === 'admission-authorized'
      );
      await admit(plan, authorization);
    };
    const result = await f.owner.restore(restore);
    assert.equal(result.operationId, restore.operationId);
    assert.equal(f.admitted(), true);
    const names = await readdir(f.catalogDirectory);
    assert(names.includes('retired-' + restore.identity.backupId + '.json'));
    assert(names.includes(restore.operationId + '.admission-authorized.json'));
    assert(names.includes(restore.operationId + '.completed.json'));
    assert(f.calls.indexOf('apply') < f.calls.indexOf('reconcile'));
    assert(f.calls.indexOf('authenticate') < f.calls.indexOf('admit'));
    assert.equal(f.calls.at(-1), 'close');
    assert.deepEqual(
      (await readdir(f.restoredDirectory)).sort(),
      RECOVERY_COMPONENTS.map((name) => name + '.capture').sort()
    );
  }
);

test(
  'Linux actual file-set importer refuses a nonempty destination without replacing foreign bytes',
  linux,
  async () => {
    const f = await fixture(true);
    const restore = await f.captured();
    const foreign = join(f.restoredDirectory, 'machine-data.capture');
    await writeFile(foreign, 'retained-foreign', { mode: 0o600, flag: 'wx' });
    f.session.apply = async (plan, manifest, files) =>
      materializeRecoveryFileSet(f.restoredDirectory, plan.destinations, manifest, files);
    await assert.rejects(f.owner.restore(restore), /must be empty/);
    assert.equal(await readFile(foreign, 'utf8'), 'retained-foreign');
    assert.equal(f.admitted(), false);
  }
);

test('Linux external catalog permanently consumes the backup and refuses a second operation', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  f.session.apply = async () => {
    throw new Error('partial import');
  };
  await assert.rejects(f.owner.restore(restore), /partial import/);
  f.calls.length = 0;
  await assert.rejects(f.owner.restore({ ...restore, operationId: randomUUID() }), /EEXIST/);
  assert.equal(f.calls.includes('acquire'), false);
  assert.equal(f.admitted(), false);
  assert((await readdir(f.catalogDirectory)).includes('restore-' + restore.identity.backupId + '.claim.json'));
});

test('Linux retired backup cannot reach a deployment or allocate a stage', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  await f.catalog.retire(restore.identity.backupId, randomUUID(), '3'.repeat(64));
  await assert.rejects(f.owner.restore(restore), /retired/);
  assert.equal(f.calls.includes('acquire'), false);
  assert.deepEqual(await readdir(f.stageDirectory), []);
});

test('Linux approved-destination refusal occurs before staging or applying', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  f.session.validatePrerequisites = async () => {
    throw new Error('destination not empty or not approved');
  };
  await assert.rejects(f.owner.restore(restore), /destination not empty/);
  assert.equal(f.calls.includes('apply'), false);
  assert.equal(f.admitted(), false);
  assert.deepEqual(await readdir(f.stageDirectory), []);
});

test(
  'Linux partial apply leaves durable apply intent and private plaintext without admission or rollback',
  linux,
  async () => {
    const f = await fixture(true);
    const restore = await f.captured();
    f.session.apply = async () => {
      throw new Error('partial import');
    };
    await assert.rejects(f.owner.restore(restore), /partial import/);
    assert((await readdir(f.catalogDirectory)).includes(restore.operationId + '.apply-intent.json'));
    assert.equal((await readdir(join(f.stageDirectory, 'recovery-stage-' + restore.operationId))).length, 7);
    assert.equal(f.calls.includes('authenticate'), false);
    assert.equal(f.admitted(), false);
  }
);

test('Linux failed consistency reconciliation never authenticates or admits', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  f.session.reconcile = async () => {
    throw new Error('SQL identity or receipt mismatch');
  };
  await assert.rejects(f.owner.restore(restore), /receipt mismatch/);
  assert.equal(f.calls.includes('authenticate'), false);
  assert.equal(f.admitted(), false);
});

test(
  'Linux renewed authentication must retain assignment, public key and exact intended recipient',
  linux,
  async () => {
    for (const change of [
      (value: RecoveryAuthentication) => {
        value.recipientId = randomUUID();
      },
      (value: RecoveryAuthentication) => {
        value.assignmentGeneration++;
      },
      (value: RecoveryAuthentication) => {
        value.machinePublicKeySha256 = '4'.repeat(64);
      }
    ]) {
      const f = await fixture(true);
      const restore = await f.captured();
      const original = f.session.authenticate;
      f.session.authenticate = async (plan, hash) => {
        const value = await original(plan, hash);
        change(value);
        return value;
      };
      await assert.rejects(f.owner.restore(restore), /identity differs|recipient authority differs/);
      assert.equal(f.admitted(), false);
      assert.equal(
        (await readdir(f.catalogDirectory)).some((name) => name.includes('admission-authorized')),
        false
      );
    }
  }
);

test('Linux old-writer exclusion lost during apply prevents reconciliation and admission', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  const original = f.session.apply;
  f.session.apply = async (plan, manifest, files) => {
    await original(plan, manifest, files);
    f.loseExclusion();
  };
  await assert.rejects(f.owner.restore(restore), /no longer excluded/);
  assert.equal(f.calls.includes('reconcile'), false);
  assert.equal(f.admitted(), false);
});

test('Linux retirement persistence failure prevents admission', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  f.catalog.retire = async () => {
    throw new Error('retirement sync refused');
  };
  await assert.rejects(f.owner.restore(restore), /retirement sync refused/);
  assert.equal(f.admitted(), false);
});

test(
  'Linux uncertain admission keeps authorization and consumption but never publishes completion',
  linux,
  async () => {
    const f = await fixture(true);
    const restore = await f.captured();
    f.session.admit = async () => {
      throw new Error('admission outcome unknown');
    };
    await assert.rejects(f.owner.restore(restore), /outcome unknown/);
    const names = await readdir(f.catalogDirectory);
    assert(names.includes(restore.operationId + '.admission-authorized.json'));
    assert.equal(names.includes(restore.operationId + '.completed.json'), false);
  }
);

test(
  'Linux stage content changed during apply refuses before authentication even if apply returned',
  linux,
  async () => {
    const f = await fixture(true);
    const restore = await f.captured();
    const original = f.session.apply;
    f.session.apply = async (plan, manifest, files) => {
      await original(plan, manifest, files);
      await writeFile(join(f.stageDirectory, 'recovery-stage-' + plan.operationId, 'machine-data.capture'), 'changed');
    };
    await assert.rejects(f.owner.restore(restore), /component (content|identity) differs/);
    assert.equal(f.calls.includes('authenticate'), false);
    assert.equal(f.admitted(), false);
  }
);

test('Linux wrong recovered key retains the claim but never stages or applies plaintext', linux, async () => {
  const f = await fixture(true);
  const restore = await f.captured();
  f.keys.withRecoveredKey = async (_reference, use) => use(randomBytes(32));
  await assert.rejects(f.owner.restore(restore), /authentication/);
  assert.deepEqual(await readdir(f.stageDirectory), []);
  assert.equal(f.calls.includes('apply'), false);
  assert((await readdir(f.catalogDirectory)).includes('restore-' + restore.identity.backupId + '.claim.json'));
});
