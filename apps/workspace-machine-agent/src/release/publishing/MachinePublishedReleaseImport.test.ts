import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { MachinePublishedImportOutcomeError, MachinePublishedReleaseImports } from './MachinePublishedReleaseImport.js';
import { assertPublisherPolicyIndependent } from './MachinePublisherPolicy.js';
import { comparePublisherVersions, publisherDigest, publisherJson } from '../MachinePublishedDistribution.js';
import { failCompleteRecordSync, failFailureJournalWrites, onlyOperation, publisherFixture, publisherNativeOptions, readFixtureJson, signFixture, writePolicy } from './MachinePublishedReleaseImport.fixture.js';

async function rejectsUncommitted(action: Promise<unknown>, expected: RegExp | { code: string }): Promise<void> {
  await assert.rejects(action, error => {
    assert(error instanceof MachinePublishedImportOutcomeError); assert.equal(error.outcome.committed, false);
    assert.equal(error.outcome.status, 'UNCOMMITTED_PRIVATE_IMPORT_FAILED_RETAINED');
    if (expected instanceof RegExp) assert.match(String((error.cause as Error).message), expected);
    else assert.equal((error.cause as NodeJS.ErrnoException).code, expected.code);
    return true;
  });
}

// UNEXECUTED DRAFT. Actual archive/filesystem owners require Linux root + Node24; no alternate guard path.
// Fixtures remain under /root/gaia-publisher-import-*; private signing keys remain memory-only and are never logged.
// FixturePublisherGate tests the domain protocol, not /usr/bin/flock/native lock qualification.
test('version floor compares bounded semver components rather than lexicographic strings', () => {
  assert(comparePublisherVersions('1.10.0', '1.2.99') > 0); assert(comparePublisherVersions('2.0.0', '1.99.99') > 0);
  assert.equal(comparePublisherVersions('1.2.3', '1.2.3'), 0); assert.throws(() => comparePublisherVersions('01.2.3', '1.0.0'));
});
test('independent trust rejects candidate/store locations and repeated policy paths', () => {
  const root = resolve('publisher-policy-fixture'), candidate = join(root, 'candidate'), store = join(root, 'store');
  const locations = { authority: join(root, 'authority/authority.json'), policy: join(root, 'authority/policy.json'), floor: join(root, 'retained-floor/floor.json') };
  assert.doesNotThrow(() => assertPublisherPolicyIndependent(locations, candidate, store));
  assert.throws(() => assertPublisherPolicyIndependent({ ...locations, policy: join(candidate, 'policy.json') }, candidate, store));
  assert.throws(() => assertPublisherPolicyIndependent({ ...locations, floor: join(store, 'floor.json') }, candidate, store));
  assert.throws(() => assertPublisherPolicyIndependent({ ...locations, floor: locations.authority }, candidate, store));
});
test('real signed archive -> private UUID admission -> current guarded tree use, without executable promotion', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID();
  const result = await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  assert.equal(result.releaseId, releaseId); assert.equal(result.root, join(f.locations.store, 'operations', result.operationId, 'payload'));
  const complete = await readFixtureJson(join(await onlyOperation(f), 'complete.json')) as { status: string; tuple: { descriptor: unknown } };
  assert.equal(complete.status, 'complete-private-import'); assert.equal(Object.hasOwn(complete.tuple.descriptor as object, 'releaseId'), false);
  let calls = 0;
  await f.imports.withAdmittedRelease(releaseId, f.intent, async actual => { calls++; assert.deepEqual(actual, result); });
  assert.equal(calls, 1); assert.deepEqual((await readdir(f.locations.store)).sort(), ['bindings', 'operations']);
});
test('bad detached signature leaves protected inputs/failure but no extracted tree or UUID reservation', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(), signature = await readFile(join(f.distribution, 'release-distribution.sig'));
  signature[0] ^= 1; await writeFile(join(f.distribution, 'release-distribution.sig'), signature);
  await rejectsUncommitted(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), /signature refused/);
  const operation = await onlyOperation(f); await lstat(join(operation, 'failure.json'));
  await assert.rejects(lstat(join(operation, 'payload')), { code: 'ENOENT' });
  await assert.rejects(lstat(join(f.locations.store, 'bindings', releaseId + '.json')), { code: 'ENOENT' });
});
test('exact signed payload digest does not substitute for strict prewrite archive validation', publisherNativeOptions, async () => {
  const f = await publisherFixture(), path = join(f.distribution, 'native-payload.tar');
  const bytes = Buffer.concat([await readFile(path), Buffer.alloc(512, 1)]); await writeFile(path, bytes);
  f.descriptor.payload = { file: 'native-payload.tar', sha256: publisherDigest(bytes), bytes: bytes.length }; await signFixture(f);
  await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId: randomUUID(), expected: f.intent }));
  const operation = await onlyOperation(f); await lstat(join(operation, 'failure.json'));
  await assert.rejects(lstat(join(operation, 'payload')), { code: 'ENOENT' });
});
test('trusted expected source/version tuple mismatch cannot be changed by the signed candidate', publisherNativeOptions, async () => {
  const f = await publisherFixture();
  await rejectsUncommitted(f.imports.import({ distributionDirectory: f.distribution, releaseId: randomUUID(),
    expected: { ...f.intent, sourceRevision: 'c'.repeat(40) } }), /intent mismatch/);
  await assert.rejects(lstat(join(await onlyOperation(f), 'payload')), { code: 'ENOENT' });
});
test('missing independent authority fails before allocating an operation', publisherNativeOptions, async () => {
  const f = await publisherFixture();
  const imports = new MachinePublishedReleaseImports({ ...f.locations, authority: join(f.root, 'authority/missing.json') }, f.gate);
  await assert.rejects(imports.import({ distributionDirectory: f.distribution, releaseId: randomUUID(), expected: f.intent }), { code: 'ENOENT' });
  await assert.rejects(lstat(join(f.locations.store, 'operations')), { code: 'ENOENT' });
});
test('disabled independent authority fails before allocating an operation', publisherNativeOptions, async () => {
  const f = await publisherFixture(); await writeFile(f.locations.authority, publisherJson({ version: 1, status: 'disabled', generation: 1, policySha256: 'a'.repeat(64) }));
  await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId: randomUUID(), expected: f.intent }), /authority disabled/);
  await assert.rejects(lstat(join(f.locations.store, 'operations')), { code: 'ENOENT' });
});
test('independent generation floor refuses a restored older policy', publisherNativeOptions, async () => {
  const f = await publisherFixture(); await writeFile(f.locations.floor, publisherJson({ version: 1, generation: 2, minimumReleaseVersion: '1.0.0' }));
  await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId: randomUUID(), expected: f.intent }), /below independent floor/);
  await assert.rejects(lstat(join(f.locations.store, 'operations')), { code: 'ENOENT' });
});
test('independent release version floor rejects an otherwise valid signed old tuple', publisherNativeOptions, async () => {
  const f = await publisherFixture(); await writeFile(f.locations.floor, publisherJson({ version: 1, generation: 1, minimumReleaseVersion: '1.3.0' }));
  await rejectsUncommitted(f.imports.import({ distributionDirectory: f.distribution, releaseId: randomUUID(), expected: f.intent }), /version floor/);
  await assert.rejects(lstat(join(await onlyOperation(f), 'payload')), { code: 'ENOENT' });
});
test('key revocation between extraction and final commit retains an unadmitted private tree', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID();
  f.gate.before = async count => { if (count === 2) await writePolicy(f, { keys: [{ ...f.publicKey, state: 'revoked' }] }, 2); };
  await rejectsUncommitted(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), /revoked publisher key/);
  const operation = await onlyOperation(f); await lstat(join(operation, 'payload')); await lstat(join(operation, 'failure.json'));
  await assert.rejects(lstat(join(operation, 'complete.json')), { code: 'ENOENT' });
  await assert.rejects(lstat(join(f.locations.store, 'bindings', releaseId + '.json')), { code: 'ENOENT' });
});
test('manifest revocation after complete import denies the current use callback', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(); await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  await f.gate.run(() => writePolicy(f, { revokedManifestSha256: [publisherDigest(f.manifest)] }, 2)); let calls = 0;
  await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; }), /Revoked manifest/); assert.equal(calls, 0);
});
test('descriptor revocation after complete import denies the current use callback', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(); await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  const digest = publisherDigest(await readFile(join(f.distribution, 'release-distribution.json')));
  await f.gate.run(() => writePolicy(f, { revokedDescriptorSha256: [digest] }, 2)); let calls = 0;
  await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; }), /Revoked descriptor/); assert.equal(calls, 0);
});
test('immutable local UUID cannot be reused even for the identical signed tuple', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(); await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  const binding = await readFile(join(f.locations.store, 'bindings', releaseId + '.json'));
  await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), /already installed/);
  assert.deepEqual(await readFile(join(f.locations.store, 'bindings', releaseId + '.json')), binding);
  assert.equal((await readdir(join(f.locations.store, 'operations'))).length, 1);
});
test('late exclusive complete-record conflict preserves prepared reservation, full partials and refusal', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID();
  f.gate.before = async count => { if (count === 2) await writeFile(join(await onlyOperation(f), 'complete.json'), 'retained conflict\n', { flag: 'wx', mode: 0o600 }); };
  await rejectsUncommitted(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), { code: 'EEXIST' });
  const operation = await onlyOperation(f); for (const name of ['prepared.json', 'failure.json', 'payload']) await lstat(join(operation, name));
  await lstat(join(f.locations.store, 'bindings', releaseId + '.json')); let calls = 0;
  await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; })); assert.equal(calls, 0);
});
test('post-complete gate release error reports committed private import rather than contradictory failure', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID();
  f.gate.after = async count => { if (count === 2) throw Object.assign(new Error('SYNTHETIC gate release EIO'), { code: 'EIO' }); };
  await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), error => {
    assert(error instanceof MachinePublishedImportOutcomeError); assert.equal(error.outcome.committed, true);
    assert.equal(error.outcome.status, 'COMMITTED_PRIVATE_IMPORT_REPORTING_UNCERTAIN');
    assert.equal((error.cause as NodeJS.ErrnoException).code, 'EIO'); return true;
  });
  const operation = await onlyOperation(f); await lstat(join(operation, 'complete.json'));
  await assert.rejects(lstat(join(operation, 'failure.json')), { code: 'ENOENT' }); let calls = 0;
  await f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; }); assert.equal(calls, 1);
});
test('post-commit failure-journal ENOSPC fault is uncalled; durable complete stays explicit authority prerequisite', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(), fault = await failFailureJournalWrites(f);
  try {
    f.gate.after = async count => { if (count === 2) throw new Error('SYNTHETIC post-commit release error'); };
    await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), error => {
      assert(error instanceof MachinePublishedImportOutcomeError); assert.equal(error.outcome.committed, true);
      assert.equal(error.journalError, undefined); return true;
    });
    assert.equal(fault.observed.attempts, 0); let calls = 0;
    await f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; }); assert.equal(calls, 1);
    await assert.rejects(lstat(join(await onlyOperation(f), 'failure.json')), { code: 'ENOENT' });
  } finally { fault.restore(); }
});
test('precommit refusal plus actual failure-journal ENOSPC retains both errors and cannot supply a complete admission', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(), fault = await failFailureJournalWrites(f);
  try {
    f.gate.before = async count => { if (count === 2) throw Object.assign(new Error('SYNTHETIC precommit EIO'), { code: 'EIO' }); };
    await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), error => {
      assert(error instanceof MachinePublishedImportOutcomeError); assert.equal(error.outcome.committed, false);
      assert.equal(error.outcome.status, 'UNCOMMITTED_PRIVATE_IMPORT_FAILED_RETAINED');
      if (error.outcome.committed === false) assert.equal(error.outcome.failureJournalPersisted, false);
      assert.equal((error.cause as NodeJS.ErrnoException).code, 'EIO');
      assert.equal((error.journalError as NodeJS.ErrnoException).code, 'ENOSPC'); return true;
    });
    assert.equal(fault.observed.attempts, 1); const operation = await onlyOperation(f); await lstat(join(operation, 'payload'));
    await assert.rejects(lstat(join(operation, 'complete.json')), { code: 'ENOENT' }); let calls = 0;
    await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; })); assert.equal(calls, 0);
  } finally { fault.restore(); }
});
test('modified extracted executable bytes deny use before any callback', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(), imported = await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  await writeFile(join(imported.root, 'apps/workspace-machine-agent/dist/index.js'), 'changed fixture data\n'); let calls = 0;
  await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; })); assert.equal(calls, 0);
});
test('extra private operation membership denies use rather than accepting copied receipt JSON alone', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(); await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  await writeFile(join(await onlyOperation(f), 'unrecorded.json'), '{}\n', { flag: 'wx', mode: 0o600 }); let calls = 0;
  await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; })); assert.equal(calls, 0);
});
test('caller mutation during staging cannot replace captured immutable release identity', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(), request = { distributionDirectory: f.distribution, releaseId, expected: { ...f.intent } };
  f.gate.after = async count => { if (count === 1) { request.releaseId = randomUUID(); request.expected.sourceRevision = 'd'.repeat(40); } };
  const result = await f.imports.import(request); assert.equal(result.releaseId, releaseId);
  await f.imports.withAdmittedRelease(releaseId, f.intent, async () => {});
});
test('cooperating policy update queues behind an active guarded use decision', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(); await f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent });
  let entered = () => {}, finish = () => {}, updated = false;
  const started = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { finish = resolve; });
  const use = f.imports.withAdmittedRelease(releaseId, f.intent, async () => { entered(); await held; assert.equal(updated, false); });
  await started; const update = f.gate.run(async () => { await writePolicy(f, { keys: [{ ...f.publicKey, state: 'revoked' }] }, 2); updated = true; });
  finish(); await Promise.all([use, update]); assert.equal(updated, true); let calls = 0;
  await assert.rejects(f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; })); assert.equal(calls, 0);
});

test('complete-sync unknown outcome stays unknown even if a later fresh guard accepts readable complete bytes', publisherNativeOptions, async () => {
  const f = await publisherFixture(), releaseId = randomUUID(), fault = await failCompleteRecordSync(f);
  const observation: { retained?: MachinePublishedImportOutcomeError } = {};
  try {
    await assert.rejects(f.imports.import({ distributionDirectory: f.distribution, releaseId, expected: f.intent }), error => {
      assert(error instanceof MachinePublishedImportOutcomeError); observation.retained = error;
      assert.equal(error.outcome.committed, 'unknown'); assert.equal(error.outcome.status, 'PRIVATE_IMPORT_COMMIT_DURABILITY_UNCERTAIN');
      assert.equal((error.cause as NodeJS.ErrnoException).code, 'EIO'); return true;
    });
    assert.equal(fault.observed.attempts, 1); const operation = await onlyOperation(f);
    for (const name of ['complete.json', 'prepared.json', 'payload']) await lstat(join(operation, name));
    await assert.rejects(lstat(join(operation, 'failure.json')), { code: 'ENOENT' });
  } finally { fault.restore(); }
  // A new explicit call performs current policy/signature/archive/tree checks; it does not retry import.
  let calls = 0; await f.imports.withAdmittedRelease(releaseId, f.intent, async () => { calls++; }); assert.equal(calls, 1);
  assert(observation.retained); assert.equal(observation.retained.outcome.committed, 'unknown');
});

test('structured outcome serialization omits original and journal failure values while preserving their identities', () => {
  const original = { syntheticPrivateValue: 'SYNTHETIC-CAUSE-MUST-NOT-SERIALIZE' };
  const journal = { syntheticPrivateValue: 'SYNTHETIC-JOURNAL-MUST-NOT-SERIALIZE' };
  const outcome = { status: 'UNCOMMITTED_PRIVATE_IMPORT_FAILED_RETAINED' as const, committed: false as const,
    operationId: '11111111-1111-1111-1111-111111111111', releaseId: '22222222-2222-2222-2222-222222222222', failureJournalPersisted: false };
  const error = new MachinePublishedImportOutcomeError(outcome, original, journal);
  assert.strictEqual(error.cause, original); assert.strictEqual(error.journalError, journal);
  assert.equal(Object.getOwnPropertyDescriptor(error, 'cause')?.enumerable, false);
  assert.equal(Object.getOwnPropertyDescriptor(error, 'journalError')?.enumerable, false);
  const serialized = JSON.stringify(error); assert(!serialized.includes('MUST-NOT-SERIALIZE'));
  assert.deepEqual(JSON.parse(serialized).outcome, outcome); assert(Object.isFrozen(error.outcome));
});
