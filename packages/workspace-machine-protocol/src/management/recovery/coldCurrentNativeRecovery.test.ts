import { assessColdCurrentNativeTransformation as assess, ColdCurrentNativeReadbackSchema, type ColdCurrentNativePrefix } from './coldCurrentNativeTransformation.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { originalNativeCapacityPolicyBytes } from '../capacity/activeCapacity.js';
import {
  ColdCurrentNativePlanSchema, ColdCurrentNativePendingOriginSchema, ColdCurrentNativeSignedCompletionSchema,
  COLD_CURRENT_NATIVE_PLAN_BYTES, coldCurrentNativePlanBytes, parseColdCurrentNativePlanBytes,
  coldCurrentNativeSignedCompletionBytes, parseColdCurrentNativeSignedCompletionBytes,
  coldCurrentNativeCompletionSigningBytes, coldCurrentNativeAcceptedRecordBytes,
  assertColdCurrentNativeCompletion, coldCurrentNativeDigest, ColdCurrentNativeOfflineIntentSchema,
  coldCurrentNativeOfflineIntentSigningBytes, coldCurrentNativeOfflineIntentBytes, parseColdCurrentNativeOfflineIntentBytes,
  assertColdCurrentNativeOfflineIntent, ColdCurrentNativeOfflineOriginSchema,
  ColdCurrentNativeCompletionQuerySchema, coldCurrentNativeCompletionQueryBytes,
  ColdCurrentNativeCompletionReplyPayloadSchema, coldCurrentNativeCompletionReplySigningBytes,
  coldCurrentNativeCompletionReplyBytes, verifyColdCurrentNativeCompletionReply
} from './coldCurrentNativeRecovery.js';
import {
  ColdCurrentNativePreparationPermitSchema, ColdCurrentNativeSignedPreparationPermitSchema,
  ColdCurrentNativePreparationTrustSchema, coldCurrentNativePreparationSigningBytes,
  coldCurrentNativePreparationPermitBytes, parseColdCurrentNativePreparationPermitBytes,
  assertColdCurrentNativePreparationPermit, coldCurrentNativePreparationStateDigest, coldCurrentNativePreparationGuardBytes
} from './coldCurrentNativeRecovery.js';
import { fixture, readback, acceptance, hash, id } from './coldCurrentNativeRecovery.test.fixture.js';

test('current cold plan is closed canonical JSON plus one LF, with genuine current revision-1 semantics', () => {
  const { plan } = fixture(), raw = coldCurrentNativePlanBytes(plan);
  assert.equal(raw.at(-1), 10);
  assert.deepEqual(parseColdCurrentNativePlanBytes(raw), plan);
  assert.equal(plan.target.policy.revision, 1);
  assert.notEqual(plan.target.policy.id, plan.source.policy.id);
  for (const bad of [Buffer.from(JSON.stringify(plan)), Buffer.from(JSON.stringify(plan, null, 2) + '\n'),
  Buffer.concat([raw, Buffer.from('\n')]), Buffer.from(raw.toString().replace('"version":1', '"version":1,"version":1')),
  Buffer.alloc(COLD_CURRENT_NATIVE_PLAN_BYTES + 1, 32), Buffer.from([0xff])]) {
    assert.throws(() => parseColdCurrentNativePlanBytes(bad));
  }
  assert(!ColdCurrentNativePlanSchema.safeParse({ ...plan, manualRecovery: {} }).success);
});

test('current cold source, recipient, retirement, qualification and complete source authority maps cannot be substituted', () => {
  const { plan } = fixture();
  const bad = [
    { ...plan, target: { ...plan.target, assignment: { ...plan.target.assignment, assignmentGeneration: 3 } } },
    { ...plan, target: { ...plan.target, credentialEpoch: 1 } },
    { ...plan, target: { ...plan.target, bootId: plan.source.bootId } },
    { ...plan, target: { ...plan.target, policy: { ...plan.target.policy, revision: 2 } } },
    { ...plan, target: { ...plan.target, software: { ...plan.target.software, releaseId: id(99) } } },
    { ...plan, target: { ...plan.target, software: { ...plan.target.software, selectionSha256: hash('unmapped selection') } } },
    { ...plan, target: { ...plan.target, software: { ...plan.target.software, bootstrapStateSha256: hash('unmapped bootstrap') } } },
    { ...plan, target: { ...plan.target, native: { ...plan.target.native, qualifiedPlatformSha256: hash('fake qualification') } } },
    { ...plan, backup: { ...plan.backup, components: plan.backup.components.slice(1) } },
    { ...plan, retirement: { ...plan.retirement, finalCutSha256: plan.backup.consistentCutSha256 } },
    { ...plan, retirement: { ...plan.retirement, completedAt: '2026-11-16T00:00:00.000Z' } },
    { ...plan, transformation: { ...plan.transformation, sql: plan.transformation.sql.filter(row => row.disposition !== 'credential-retired') } },
    { ...plan, transformation: { ...plan.transformation, sourceCredentialRows: 0 } },
    { ...plan, transformation: { ...plan.transformation, files: plan.transformation.files.filter(row => row.action !== 'archive') } },
    { ...plan, transformation: { ...plan.transformation, sql: [...plan.transformation.sql, plan.transformation.sql[0]] } },
    { ...plan, transformation: { ...plan.transformation, retainedHistorySha256: hash('rewritten unknown outcome') } },
    { ...plan, backup: { ...plan.backup, sqlCatalog: { ...plan.backup.sqlCatalog, entries: plan.backup.sqlCatalog.entries + 1 } } },
    { ...plan, backup: { ...plan.backup, filesystemCatalog: { ...plan.backup.filesystemCatalog, entries: plan.backup.filesystemCatalog.entries + 1 } } },
    { ...plan, transformation: { ...plan.transformation, files: plan.transformation.files.filter(row => row.role !== 'agent-service') } },
    { ...plan, transformation: { ...plan.transformation, files: plan.transformation.files.filter(row => row.role !== 'native-policy') } },
  ];
  for (const value of bad) assert(!ColdCurrentNativePlanSchema.safeParse(value).success);
  const history = plan.transformation.sql.find(row => row.relation === 'workspace_machine_routed_invocations')!;
  assert.equal(history.disposition, 'preserve');
  assert.equal(history.sourceRowSha256, history.targetRowSha256);
  const selectionAsManifest = structuredClone(plan);
  selectionAsManifest.target.native.policy.build.agentReleaseSha256 = selectionAsManifest.target.software.selectionSha256;
  selectionAsManifest.target.native.policySha256 = hash(originalNativeCapacityPolicyBytes(selectionAsManifest.target.native.policy).toString());
  const manifestPolicy = selectionAsManifest.transformation.files.find(row => row.role === 'native-policy' && row.action !== 'archive')!;
  manifestPolicy.action = 'replace';
  manifestPolicy.target.sha256 = selectionAsManifest.target.native.policySha256;
  selectionAsManifest.transformation.targetFilesystemCatalogSha256 = coldCurrentNativeDigest({
    unchanged: selectionAsManifest.transformation.unchangedFilesystem,
    transformed: selectionAsManifest.transformation.files.filter(row => row.action !== 'absent-until-accepted').map(row => row.target)
  });
  assert(!ColdCurrentNativePlanSchema.safeParse(selectionAsManifest).success); // Coherent raw policy hash cannot make selection bytes a software manifest.
  const noIdentityArchive = structuredClone(plan);
  noIdentityArchive.transformation.files = noIdentityArchive.transformation.files.filter(row => row.action !== 'archive');
  noIdentityArchive.transformation.files.find(row => row.role === 'agent-identity' && row.action !== 'archive')!.source = null;
  noIdentityArchive.transformation.sourceAuthorityFiles = 0;
  noIdentityArchive.backup.authorityFiles = { entries: 0, sha256: coldCurrentNativeDigest([]) };
  const sourceFiles = [...new Map(noIdentityArchive.transformation.files.filter(row => row.source !== null)
    .map(row => [row.source!.filesystemUuid + row.source!.path, row.source!])).values()]
    .sort((a, b) => Buffer.compare(Buffer.from(a.filesystemUuid + a.path), Buffer.from(b.filesystemUuid + b.path)));
  noIdentityArchive.transformation.sourceFilesystemCatalogSha256 = coldCurrentNativeDigest({ unchanged: noIdentityArchive.transformation.unchangedFilesystem, transformed: sourceFiles });
  noIdentityArchive.backup.filesystemCatalog = {
    entries: noIdentityArchive.transformation.unchangedFilesystem.entries + sourceFiles.length,
    sha256: noIdentityArchive.transformation.sourceFilesystemCatalogSha256
  };
  noIdentityArchive.transformation.targetFilesystemCatalogSha256 = coldCurrentNativeDigest({
    unchanged: noIdentityArchive.transformation.unchangedFilesystem,
    transformed: noIdentityArchive.transformation.files.filter(row => row.action !== 'absent-until-accepted').map(row => row.target)
  });
  assert(!ColdCurrentNativePlanSchema.safeParse(noIdentityArchive).success); // Even coherently rehashed omissions cannot erase the protected original identity.
});

test('current cold physical inputs preserve the authenticated installation independently of the service namespace', () => {
  const { plan } = fixture();
  const sourceInput = '/var/lib/gaia-machine-installations/' + plan.source.native.policy.installationId + '/input';
  const targetInput = '/var/lib/gaia-machine-installations/' + plan.target.native.policy.installationId + '/input';
  assert.equal(sourceInput, targetInput);
  assert.equal(plan.target.native.policy.installationId, plan.source.native.policy.installationId);
  assert.deepEqual(plan.target.native.policy, plan.source.native.policy);
  assert.equal(plan.transformation.files.find(row => row.role === 'native-policy' && row.action !== 'archive')!.action, 'preserve');
  const foreignInput = '/var/lib/gaia-machine-installations/' + id(99) + '/input';
  const carriers = [['agent-configuration', 'config.json'], ['native-policy', 'native-capacity.json'],
  ['native-preparation-entered', 'native-capacity-preparation-entered.json'],
  ['native-preparation-result', 'native-capacity-prepared.json'], ['agent-service', 'service.json']] as const;
  const relocated = structuredClone(plan);
  relocated.target.native.policy.installationId = relocated.operationId;
  relocated.target.native.policySha256 = hash(originalNativeCapacityPolicyBytes(relocated.target.native.policy).toString());
  const relocatedPolicy = relocated.transformation.files.find(row => row.role === 'native-policy' && row.action !== 'archive')!;
  relocatedPolicy.action = 'replace';
  relocatedPolicy.target.sha256 = relocated.target.native.policySha256;
  relocated.transformation.targetFilesystemCatalogSha256 = coldCurrentNativeDigest({
    unchanged: relocated.transformation.unchangedFilesystem,
    transformed: relocated.transformation.files.filter(row => row.action !== 'absent-until-accepted').map(row => row.target)
  });
  const relocationResult = ColdCurrentNativePlanSchema.safeParse(relocated);
  assert(!relocationResult.success);
  assert(relocationResult.error.issues.some(issue => issue.message ===
    'Cold restore must preserve the authenticated native installation identity and unchanged signed tree locations'));
  for (const [role, name] of carriers) {
    const row = plan.transformation.files.find(row => row.role === role && row.action !== 'archive')!;
    assert.equal(row.source!.path, sourceInput + '/' + name);
    assert.equal(row.target.path, targetInput + '/' + name);
    const archived = plan.transformation.files.find(row => row.role === role && row.action === 'archive')!;
    assert.equal(archived.source!.path, row.source!.path);
  }
  assert.equal(plan.transformation.files.find(row => row.role === 'data-association')!.target.path,
    targetInput + '/cold-data-association/' + plan.operationId + '.json');
  assert.equal(plan.transformation.files.find(row => row.role === 'offline-origin')!.target.path,
    targetInput + '/cold-offline-origin.json');
  const acceptedOrigin = plan.transformation.files.find(row => row.role === 'accepted-origin')!;
  assert.equal(acceptedOrigin.target.path, targetInput + '/cold-accepted-origin.json');
  assert.equal(acceptedOrigin.action, 'absent-until-accepted');
  assert.equal(acceptedOrigin.phase, 'after-acceptance');
  assert.equal(acceptedOrigin.target.sha256, null);
  assert.equal(acceptedOrigin.target.bytes, 0);
  for (const [role, suffix] of [['offline-origin', 'cold-offline-origin.json'],
  ['data-association', 'cold-data-association/' + plan.operationId + '.json'],
  ['accepted-origin', 'cold-accepted-origin.json']] as const) {
    for (const wrongRoot of ['/etc/gaia/workspace-machine-agent', foreignInput]) {
      const bad = structuredClone(plan), row = bad.transformation.files.find(row => row.role === role)!;
      row.target.path = wrongRoot + '/' + suffix;
      bad.transformation.files.sort((a, b) => Buffer.compare(Buffer.from(a.target.filesystemUuid + a.target.path), Buffer.from(b.target.filesystemUuid + b.target.path)));
      bad.transformation.targetFilesystemCatalogSha256 = coldCurrentNativeDigest({
        unchanged: bad.transformation.unchangedFilesystem,
        transformed: bad.transformation.files.filter(row => row.action !== 'absent-until-accepted').map(row => row.target)
      });
      const result = ColdCurrentNativePlanSchema.safeParse(bad);
      assert(!result.success, role + ' accepted ' + wrongRoot);
      assert(result.error.issues.some(issue => issue.message === (role === 'offline-origin'
        ? 'Offline origin must bind the physical target installation input' : role === 'accepted-origin'
          ? 'Post-A accepted origin must reserve the physical target installation input' : 'Current purpose-specific data association receipt differs')));
      assert(!result.error.issues.some(issue => issue.message === 'Complete unchanged-domain roots and exact transformed object maps differ'
        || issue.message === 'Complete original authority archive differs'));
    }
  }
  for (const [role, name] of carriers) for (const side of ['source', 'target'] as const) {
    for (const wrongRoot of ['/etc/gaia/workspace-machine-agent', foreignInput]) {
      const bad = structuredClone(plan), files = bad.transformation.files;
      const row = files.find(row => row.role === role && row.action !== 'archive')!;
      if (side === 'source') {
        row.source!.path = wrongRoot + '/' + name;
        const archived = files.find(row => row.role === role && row.action === 'archive')!;
        archived.source!.path = row.source!.path;
        archived.target.path = bad.target.data.mountpoint + '/cold-recovery-history/' + bad.operationId + '/source' + row.source!.path;
      } else row.target.path = wrongRoot + '/' + name;
      // Rehash the complete catalogs and exact inactive archive: refusal must be the physical installation join.
      files.sort((a, b) => Buffer.compare(Buffer.from(a.target.filesystemUuid + a.target.path), Buffer.from(b.target.filesystemUuid + b.target.path)));
      const originals = [...new Map(files.filter(row => row.source !== null)
        .map(row => [row.source!.filesystemUuid + row.source!.path, row.source!])).values()]
        .sort((a, b) => Buffer.compare(Buffer.from(a.filesystemUuid + a.path), Buffer.from(b.filesystemUuid + b.path)));
      bad.transformation.sourceFilesystemCatalogSha256 = coldCurrentNativeDigest({ unchanged: bad.transformation.unchangedFilesystem, transformed: originals });
      bad.transformation.targetFilesystemCatalogSha256 = coldCurrentNativeDigest({
        unchanged: bad.transformation.unchangedFilesystem,
        transformed: files.filter(row => row.action !== 'absent-until-accepted').map(row => row.target)
      });
      bad.backup.filesystemCatalog = {
        entries: bad.transformation.unchangedFilesystem.entries + originals.length,
        sha256: bad.transformation.sourceFilesystemCatalogSha256
      };
      bad.backup.authorityFiles = {
        entries: files.filter(row => row.action === 'archive').length,
        sha256: coldCurrentNativeDigest(files.filter(row => row.action === 'archive').map(row => row.source))
      };
      const result = ColdCurrentNativePlanSchema.safeParse(bad);
      assert(!result.success, role + ' ' + side + ' accepted ' + wrongRoot);
      assert(result.error.issues.some(issue => issue.message === 'Exact source/target authority carrier binding differs'));
      assert(!result.error.issues.some(issue => issue.message === 'Complete unchanged-domain roots and exact transformed object maps differ'
        || issue.message === 'Complete original authority archive differs'));
    }
  }
});

test('accepted completion requires actual independent issuer signature and exact current catalog/principal/full transformation readback', () => {
  const f = fixture(), observed = readback(f.plan, true), a = acceptance(f, observed), digest = coldCurrentNativeDigest(observed);
  assertColdCurrentNativeCompletion(f.plan, a.signed, a.currentA, digest);
  assert.deepEqual(parseColdCurrentNativeSignedCompletionBytes(coldCurrentNativeSignedCompletionBytes(a.signed)), a.signed);
  const shaped = { ...a.signed, signature: 'A'.repeat(86) };
  assert(ColdCurrentNativeSignedCompletionSchema.safeParse(shaped).success); // Shape is explicitly not A authority.
  assert.throws(() => assertColdCurrentNativeCompletion(f.plan, shaped, {
    ...a.currentA,
    signedCompletionSha256: coldCurrentNativeDigest(shaped)
  }, digest));
  for (const currentA of [{ ...a.currentA, operationId: id(99) }, { ...a.currentA, enrollmentSha256: hash('other enrollment') },
  { ...a.currentA, currentCatalog: f.plan.authority.priorCatalog },
  { ...a.currentA, principalCertificateSha256: hash('other principal') },
  { ...a.currentA, signedCompletionSha256: hash('another completion') }]) {
    assert.throws(() => assertColdCurrentNativeCompletion(f.plan, a.signed, currentA, digest));
  }
  assert.throws(() => assertColdCurrentNativeCompletion(f.plan, a.signed, a.currentA, hash('different actual target')));
  const wrong = { ...a.signed.completion, registrationId: id(99), acceptedCatalog: { ...a.signed.completion.acceptedCatalog } };
  wrong.acceptedCatalog.entrySha256 = hash(coldCurrentNativeAcceptedRecordBytes(wrong).toString());
  const wrongSigned = { completion: wrong, signature: sign(null, coldCurrentNativeCompletionSigningBytes(wrong), f.issuer.privateKey).toString('base64url') };
  assert.throws(() => assertColdCurrentNativeCompletion(f.plan, wrongSigned, {
    ...a.currentA,
    currentCatalog: wrong.acceptedCatalog, signedCompletionSha256: coldCurrentNativeDigest(wrongSigned)
  }, digest));
});

test('cold pending origin is a separate closed nonadmitting family and never a manual recovery/reattempt fallback', () => {
  const value = {
    version: 1, purpose: 'cold-current-native', operationId: id(1), completionSha256: hash('completion'),
    registrationId: id(1), policySha256: hash('policy'), phase: 'pending-unreconciled'
  };
  assert(ColdCurrentNativePendingOriginSchema.safeParse(value).success);
  for (const bad of [{ ...value, manualRecovery: {} }, { ...value, manualReattempt: {} },
  { ...value, purpose: 'manual-recovery' }, { ...value, registrationId: id(2) }, { ...value, admissionGranted: true },
  { ...value, phase: 'active' }]) assert(!ColdCurrentNativePendingOriginSchema.safeParse(bad).success);
});

test('current cold prefix keeps SQL atomic and filesystem exact old/target, with no intent-free adoption', () => {
  const f = fixture(), p = f.plan, old = readback(p, false), target = readback(p, true),
    intent = {
      version: 1, profile: 'gaia-cold-current-native-prefix-v1', operationId: p.operationId,
      planSha256: coldCurrentNativeDigest(p), phase: 'intent'
    } as const;
  assert.equal(assess(p, null, old).action, 'write-intent');
  assert.throws(() => assess(p, null, target));
  const partial = structuredClone(old), archive = p.transformation.files.find(row => row.action === 'archive')!;
  Object.assign(partial.files.find(row => row.path === archive.target.path)!, archive.target);
  assert.equal(assess(p, intent, partial).action, 'continue-original-map'); // Copy old identity to retained archive before live replacement.
  const mixedSql = structuredClone(old), changed = target.sql.find(row => row.relation === 'workspace_computers')!;
  mixedSql.sql.find(row => row.relation === changed.relation && row.key === changed.key)!.sha256 = changed.sha256;
  assert.throws(() => assess(p, intent, mixedSql));
  for (const bad of [{ ...intent, operationId: id(99) }, { ...intent, planSha256: hash('different plan') }]) assert.throws(() => assess(p, bad, old));
});

test('current cold crash after exact target publication finalizes receipts without a second transformation or source-authority revival', () => {
  const f = fixture(), p = f.plan, target = readback(p, true), planSha256 = coldCurrentNativeDigest(p),
    intent = { version: 1, profile: 'gaia-cold-current-native-prefix-v1', operationId: p.operationId, planSha256, phase: 'intent' } as const;
  const first = assess(p, intent, target);
  assert.equal(first.action, 'record-transformed');
  assert.equal(first.origin, null);
  assert(Object.isFrozen(first));
  const transformed = { ...intent, phase: 'transformed', targetReadbackSha256: first.targetReadbackSha256! } as const;
  const a = acceptance(f, target), publish = assess(p, transformed, target, a);
  assert.equal(publish.action, 'publish-pending');
  assert.equal(publish.origin?.purpose, 'cold-current-native');
  assert(Object.isFrozen(publish.origin));
  const published: ColdCurrentNativePrefix = { ...transformed, phase: 'published-pending', completionSha256: coldCurrentNativeDigest(a.signed) };
  assert.equal(assess(p, published, target, a).action, 'readback-only');
  assert.throws(() => assess(p, published, target));
  assert.throws(() => assess(p, { ...published, completionSha256: hash('other accepted result') }, target, a));
  const revived = { ...target, targetAuthority: { ...target.targetAuthority!, liveSourceCredentials: 1 } };
  assert(!ColdCurrentNativeReadbackSchema.safeParse(revived).success);
});

test('current cold preserved source and its exact archive complete together without treating replacement prefixes as complete', () => {
  const { plan: p } = fixture(), complete = readback(p, true), original = readback(p, false),
    intent = {
      version: 1, profile: 'gaia-cold-current-native-prefix-v1', operationId: p.operationId,
      planSha256: coldCurrentNativeDigest(p), phase: 'intent'
    } as const;
  const preserved = p.transformation.files.find(row => row.role === 'native-policy' && row.action === 'preserve')!,
    archive = p.transformation.files.find(row => row.role === 'native-policy' && row.action === 'archive')!;
  assert.deepEqual(preserved.source, preserved.target);
  assert.deepEqual(archive.source, preserved.target);
  assert.notEqual(archive.target.path, preserved.target.path);
  assert.equal(assess(p, intent, complete).action, 'record-transformed');
  const copiedPreserved = structuredClone(original);
  Object.assign(copiedPreserved.files.find(row => row.filesystemUuid === archive.target.filesystemUuid && row.path === archive.target.path)!, archive.target);
  assert.equal(assess(p, intent, copiedPreserved).action, 'continue-original-map');
  // A retained archive cannot hide a still-old replace target or manufacture target authority.
  const replacement = p.transformation.files.find(row => row.role === 'agent-configuration' && row.action === 'replace')!,
    copiedReplacement = structuredClone(complete);
  Object.assign(copiedReplacement.files.find(row => row.filesystemUuid === replacement.target.filesystemUuid && row.path === replacement.target.path)!, replacement.source);
  assert.throws(() => assess(p, intent, copiedReplacement));
  copiedReplacement.targetAuthority = null;
  assert.equal(assess(p, intent, copiedReplacement).action, 'continue-original-map');
  type FileObservation = (typeof complete.files)[number];
  for (const carrier of [preserved.target, archive.target]) for (const mutate of [
    (row: FileObservation) => { row.sha256 = hash('third preserved or archive bytes'); },
    (row: FileObservation) => { row.bytes = (row.bytes ?? 0) + 1; },
    (row: FileObservation) => { row.uid = 1; },
    (row: FileObservation) => { row.gid = 1; },
    (row: FileObservation) => { row.mode = 0o777; },
    (row: FileObservation) => { row.filesystemUuid = id(99); },
    (row: FileObservation) => { row.path += '.foreign'; },
  ]) {
    const bad = structuredClone(complete), row = bad.files.find(row => row.filesystemUuid === carrier.filesystemUuid && row.path === carrier.path)!;
    mutate(row);
    assert.throws(() => assess(p, intent, bad));
  }
  const missing = structuredClone(complete);
  missing.files = missing.files.filter(row => !(row.filesystemUuid === archive.target.filesystemUuid && row.path === archive.target.path));
  assert.throws(() => assess(p, intent, missing));
});

test('current cold factual readback refuses foreign/missing/third bytes, changed preserved domains and lost original authority archive', () => {
  const { plan: p } = fixture(), target = readback(p, true), intent = {
    version: 1, profile: 'gaia-cold-current-native-prefix-v1',
    operationId: p.operationId, planSha256: coldCurrentNativeDigest(p), phase: 'intent'
  } as const;
  const third = structuredClone(target);
  third.files[0].sha256 = hash('third bytes');
  const lostArchive = structuredClone(target), archive = p.transformation.files.find(row => row.action === 'archive')!;
  lostArchive.files.find(row => row.path === archive.target.path)!.sha256 = null;
  for (const bad of [third, lostArchive, { ...target, sql: target.sql.slice(1) }, { ...target, files: target.files.slice(1) },
    { ...target, sql: [...target.sql, target.sql[0]] },
    { ...target, unchangedSql: { ...target.unchangedSql, sha256: hash('rewritten history') } },
    { ...target, files: [...target.files, { filesystemUuid: p.target.data.filesystemUuid, path: '/foreign', sha256: hash('foreign'), bytes: 1, uid: 0, gid: 0, mode: 0o400 }] },
    { ...target, targetAuthority: { ...target.targetAuthority!, bootId: p.source.bootId } }]) {
    assert.throws(() => assess(p, intent, bad));
  }
});

test('A offline intent is separately signed, finite, exact-plan and never a native admission origin', () => {
  const f = fixture(), p = f.plan, approvedAt = '2026-11-16T01:01:30.000Z', end = '2026-11-16T01:04:00.000Z';
  const intent = ColdCurrentNativeOfflineIntentSchema.parse({
    version: 1, profile: 'gaia-cold-current-native-offline-intent-v1',
    operationId: p.operationId, deploymentId: p.authority.deploymentId, enrollmentId: p.authority.enrollmentId,
    enrollmentSha256: p.authority.enrollmentSha256, sourceRuntimeEnrollmentSha256: p.authority.sourceRuntimeEnrollmentSha256,
    recipientId: p.target.recipientId, recipientPrincipalCertificateSha256: p.target.principalCertificateSha256,
    recipientPublicKeySha256: createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex'),
    planSha256: coldCurrentNativeDigest(p), backupCutSha256: p.backup.consistentCutSha256,
    finalRetirementSha256: coldCurrentNativeDigest(p.retirement), transformationSha256: coldCurrentNativeDigest(p.transformation),
    priorCatalog: p.authority.priorCatalog, approvedAt, originalTaskDeadlineUtc: end, offlineOnly: true, admissionGranted: false
  });
  const envelope = (input: typeof intent) => ({
    intent: input,
    signature: sign(null, coldCurrentNativeOfflineIntentSigningBytes(input), f.issuer.privateKey).toString('base64url')
  });
  const signed = envelope(intent), now = Date.parse(approvedAt);
  assertColdCurrentNativeOfflineIntent(p, signed, f.issuerPublicKey, now);
  assert.deepEqual(parseColdCurrentNativeOfflineIntentBytes(coldCurrentNativeOfflineIntentBytes(signed)), signed);
  for (const changed of [{ ...intent, planSha256: hash('another plan') }, { ...intent, recipientId: id(99) },
  { ...intent, enrollmentSha256: hash('different A') }, { ...intent, finalRetirementSha256: hash('backup is not final retirement') },
  { ...intent, approvedAt: '2026-11-16T01:00:00.000Z' }]) {
    assert.throws(() => assertColdCurrentNativeOfflineIntent(p, envelope(changed), f.issuerPublicKey, now));
  }
  assert.throws(() => assertColdCurrentNativeOfflineIntent(p, signed, f.issuerPublicKey, Date.parse(end)));
  assert.throws(() => assertColdCurrentNativeOfflineIntent(p, signed, f.issuerPublicKey, now - 1));
  const origin = ColdCurrentNativeOfflineOriginSchema.parse({
    version: 1, purpose: 'cold-current-native-offline',
    operationId: p.operationId, planSha256: coldCurrentNativeDigest(p), intentSha256: coldCurrentNativeDigest(signed),
    registrationId: p.target.registrationId, admissionGranted: false
  });
  assert(!ColdCurrentNativePendingOriginSchema.safeParse(origin).success);
  assert(!ColdCurrentNativeSignedCompletionSchema.safeParse(signed).success);
});

test('read-only A completion reply binds actual nonce, current catalog, recipient and independent signatures without approving anything', () => {
  const f = fixture(), p = f.plan, a = acceptance(f, readback(p, true)), now = Date.parse('2026-11-16T01:02:05.000Z');
  const request = ColdCurrentNativeCompletionQuerySchema.parse({
    version: 1, purpose: 'read-current-native-completion',
    enrollmentId: p.authority.enrollmentId, operationId: p.operationId, recipientId: p.target.recipientId,
    recipientPublicKeySha256: a.signed.completion.recipientPublicKeySha256, nonce: hash('fresh request')
  });
  const body = ColdCurrentNativeCompletionReplyPayloadSchema.parse({
    version: 1, profile: 'gaia-cold-current-native-completion-readback-v1',
    nonce: request.nonce, requestSha256: createHash('sha256').update(coldCurrentNativeCompletionQueryBytes(request)).digest('hex'),
    signedCompletion: a.signed, currentA: a.currentA, issuedAt: '2026-11-16T01:02:04.000Z', expiresAt: '2026-11-16T01:02:20.000Z'
  });
  const response = (payload: typeof body) => coldCurrentNativeCompletionReplyBytes({
    payload,
    signature: sign(null, coldCurrentNativeCompletionReplySigningBytes(payload), f.issuer.privateKey).toString('base64url')
  });
  verifyColdCurrentNativeCompletionReply(response(body), request, p, f.issuerPublicKey, now);
  for (const changed of [{ ...request, nonce: hash('stale request') }, { ...request, recipientId: id(99) },
  { ...request, operationId: id(99) }, { ...request, recipientPublicKeySha256: hash('different target key') }]) {
    assert.throws(() => verifyColdCurrentNativeCompletionReply(response(body), changed, p, f.issuerPublicKey, now));
  }
  assert.throws(() => verifyColdCurrentNativeCompletionReply(response({
    ...body, currentA: {
      ...body.currentA,
      currentCatalog: p.authority.priorCatalog
    }
  }), request, p, f.issuerPublicKey, now));
  assert.throws(() => verifyColdCurrentNativeCompletionReply(response(body), request, p, f.issuerPublicKey, Date.parse(body.expiresAt)));
  assert.throws(() => verifyColdCurrentNativeCompletionReply(response(body), request, p, f.issuerPublicKey, Date.parse(body.issuedAt) - 1));
  const raw = response(body), altered = JSON.parse(raw.toString());
  altered.signature = 'A'.repeat(86);
  assert.throws(() => verifyColdCurrentNativeCompletionReply(Buffer.from(JSON.stringify(altered) + '\n'), request, p, f.issuerPublicKey, now));
  assert(!ColdCurrentNativeSignedCompletionSchema.safeParse(JSON.parse(raw.toString())).success);
});

test('backend carrier protection permits only the isolated readonly group and retains agent privacy', () => {
  const { plan } = fixture();
  assert(ColdCurrentNativePlanSchema.safeParse(plan).success);
  for (const role of ['backend-configuration', 'backend-execution', 'backend-authority'] as const) {
    for (const row of plan.transformation.files.filter(row => row.role === role)) for (const object of [row.source, row.target]) if (object)
      assert.deepEqual([object.uid, object.gid, object.mode], [0, 10001, 0o440]);
    for (const side of ['source', 'target'] as const) for (const change of [{ uid: 10001 }, { gid: 10002 }, { mode: 0o460 }, { mode: 0o444 }, { mode: 0o442 }]) {
      const changed = structuredClone(plan), row = changed.transformation.files.find(row => row.role === role && row.action === 'replace')!;
      Object.assign(row[side]!, change);
      const parsed = ColdCurrentNativePlanSchema.safeParse(changed);
      assert(!parsed.success);
      assert(parsed.error.issues.some(issue => issue.message === 'Authority carrier protection differs'));
    }
  }
  for (const role of ['agent-identity', 'agent-configuration', 'native-policy', 'agent-service', 'source-operation-history'] as const) {
    const changed = structuredClone(plan), row = changed.transformation.files.find(row => row.role === role)!;
    Object.assign(row.target, { gid: 10001, mode: 0o440 });
    const parsed = ColdCurrentNativePlanSchema.safeParse(changed);
    assert(!parsed.success);
    assert(parsed.error.issues.some(issue => issue.message === 'Authority carrier protection differs'));
  }
});

test('complete deployment map binds real carriers, preserves historical SQL and blocks missing origin/metadata/prospective receipts', () => {
  const { plan: p } = fixture(), target = readback(p, true), intent = { version: 1, profile: 'gaia-cold-current-native-prefix-v1', operationId: p.operationId, planSha256: coldCurrentNativeDigest(p), phase: 'intent' } as const;
  for (const row of p.transformation.sql.filter(row => ['credential-retired', 'connection-closed', 'head-sealed', 'writer-retired'].includes(row.disposition))) assert.equal(row.sourceRowSha256, row.targetRowSha256);
  const missingOrigin = structuredClone(target), origin = p.transformation.files.find(row => row.role === 'offline-origin')!;
  Object.assign(missingOrigin.files.find(row => row.path === origin.target.path)!, { sha256: null, bytes: null, uid: null, gid: null, mode: null });
  assert.throws(() => assess(p, intent, missingOrigin));
  const metadata = structuredClone(target);
  metadata.files.find(row => row.sha256 !== null)!.mode = 0o777;
  assert.throws(() => assess(p, intent, metadata));
  const premature = structuredClone(target), slot = p.transformation.files.find(row => row.action === 'absent-until-accepted')!;
  Object.assign(premature.files.find(row => row.path === slot.target.path)!, { sha256: hash('fabricated receipt'), bytes: 1, uid: 0, gid: 0, mode: 0o400 });
  assert.throws(() => assess(p, intent, premature));
  for (const edit of [(v: typeof p) => { v.deployment.sourceBackend.unitSha256 = hash('changed source unit'); }, (v: typeof p) => { v.deployment.sourceBackend.softwareSha256 = hash('changed source software'); }, (v: typeof p) => { v.deployment.backendFields[0].path = 'objectStorage.azure.recoveryOwned.role'; }, (v: typeof p) => { v.deployment.embeddedMaterials[0].jsonPath = 'fictitious.keyFile'; }, (v: typeof p) => { v.deployment.originalAuthorityBlobRawSha256 = hash('local catalog record'); }, (v: typeof p) => { v.transformation.files = v.transformation.files.filter(row => row.role !== 'backend-authority'); }, (v: typeof p) => { v.transformation.sql.find(row => row.disposition === 'connection-closed')!.targetRowSha256 = hash('fake closedAt'); }]) {
    const changed = structuredClone(p);
    edit(changed);
    assert(!ColdCurrentNativePlanSchema.safeParse(changed).success);
  }
});

function preparationFixture() {
  const sourceKey = generateKeyPairSync('ed25519'), sourcePublicKey = String(sourceKey.publicKey.export({ format: 'jwk' }).x);
  const f = fixture(), p = f.plan, r = p.target, trust = ColdCurrentNativePreparationTrustSchema.parse({
    version: 1,
    profile: 'gaia-cold-current-native-preparation-trust-v1', issuerPublicKey: f.issuerPublicKey,
    deploymentId: p.authority.deploymentId, enrollmentId: p.authority.enrollmentId, enrollmentSha256: p.authority.enrollmentSha256,
    sourceRuntimeEnrollmentSha256: p.authority.sourceRuntimeEnrollmentSha256, recipientId: r.recipientId, hostUuid: r.hostUuid, vmId: r.vmIds[0],
    cleanRecipientQualificationSha256: r.cleanRecipientQualificationSha256, operatorManifestSha256: hash('independent-preparation-code')
  });
  const state = {
    namespaces: [{
      name: 'identity', files: [{ name: 'assignment.json', bytes: 1, sha256: hash('actual recipient assignment') },
      { name: 'machine.json', bytes: 1, sha256: hash('actual recipient identity') }]
    }]
  };
  const permit = ColdCurrentNativePreparationPermitSchema.parse({
    version: 1, profile: 'gaia-cold-current-native-preparation-permit-v1',
    purpose: 'prepare-imported-recipient-native-capacity', operationId: p.operationId, deploymentId: p.authority.deploymentId,
    enrollmentId: p.authority.enrollmentId, enrollmentSha256: p.authority.enrollmentSha256,
    sourceRuntimeEnrollmentSha256: p.authority.sourceRuntimeEnrollmentSha256, issuerPublicKeySha256: p.authority.issuerPublicKeySha256,
    cleanRecipientQualificationSha256: trust.cleanRecipientQualificationSha256, operatorManifestSha256: trust.operatorManifestSha256,
    physicalManifestSha256: hash('observed physical union'), sourceStreamSha256: hash('observed Q records'),
    preparedPayloadSha256: hash('actual prepared bytes'), sourceExclusionSha256: hash('actual original A source exclusion'), source: { ...p.source, publicKeySha256: hash(sourcePublicKey) },
    recipient: {
      recipientId: r.recipientId, hostUuid: r.hostUuid, vmId: r.vmIds[0], bootId: r.bootId,
      principalCertificateSha256: r.principalCertificateSha256, keyPossessionProofSha256: r.keyPossessionProofSha256, importEvidenceSha256: r.importEvidenceSha256,
      publicKey: r.publicKey, credentialEpoch: r.credentialEpoch, assignment: r.assignment, configurationSha256: r.configurationSha256,
      configDigest: r.policy.configDigest, serviceSha256: r.native.serviceSha256, nativePolicy: r.native.policy, nativePolicySha256: r.native.policySha256,
      software: r.software, data: r.data, preservedStateSha256: coldCurrentNativePreparationStateDigest(state), stateNamespaces: ['identity']
    },
    issuedAt: '2026-11-16T01:00:00.000Z', expiresAt: '2026-11-16T01:05:00.000Z', offlineOnly: true, admissionGranted: false
  });
  const envelope = (value: typeof permit) => ({ permit: value, signature: sign(null, coldCurrentNativePreparationSigningBytes(value), f.issuer.privateKey).toString('base64url') });

  return { f, trust, state, permit, envelope, signed: envelope(permit) };
}
test('earlier cold preparation permit binds actual imported recipient without prospective preparation or final-plan authority', () => {
  const f = preparationFixture(), now = Date.parse(f.permit.issuedAt), raw = coldCurrentNativePreparationPermitBytes(f.signed);
  assert.deepEqual(parseColdCurrentNativePreparationPermitBytes(raw), f.signed);
  assert.deepEqual(assertColdCurrentNativePreparationPermit(f.signed, f.trust, now), f.permit);
  assert.equal(f.permit.admissionGranted, false);
  const guard = JSON.parse(coldCurrentNativePreparationGuardBytes({
    operationId: f.permit.operationId,
    installationId: f.permit.recipient.nativePolicy.installationId, selectionSha256: f.permit.recipient.software.selectionSha256,
    releaseId: f.permit.recipient.software.releaseId, manifestSha256: f.permit.recipient.software.manifestSha256
  }).toString());
  assert.equal(guard.action, 'upgrade');
  assert.equal(guard.operationId, f.permit.operationId);
  assert.deepEqual(Object.keys(guard), ['version', 'operationId', 'action', 'installationId', 'expectedSelectionSha256', 'target']);
  assert(!Object.hasOwn(guard, 'start'));
  assert(!Object.hasOwn(guard, 'admissionGranted'));
  assert(!Object.hasOwn(f.permit.recipient, 'preparationSha256'));
  for (const extra of [{ targetPreparationSha256: hash('future') }, { finalRetirementSha256: hash('future') }, { admissionGranted: true }])
    assert(!ColdCurrentNativePreparationPermitSchema.safeParse({ ...f.permit, ...extra }).success);
  assert(!ColdCurrentNativeSignedCompletionSchema.safeParse(f.signed).success);
  assert(!ColdCurrentNativeOfflineOriginSchema.safeParse(f.signed).success);
  assert.throws(() => parseColdCurrentNativePreparationPermitBytes(Buffer.from(JSON.stringify(f.signed))));
  assert.throws(() => assertColdCurrentNativePreparationPermit(f.signed, f.trust, now - 1));
  assert.throws(() => assertColdCurrentNativePreparationPermit(f.signed, f.trust, Date.parse(f.permit.expiresAt)));
  for (const mutate of [
    (p: typeof f.permit) => { p.recipient.bootId = p.source.bootId; },
    (p: typeof f.permit) => { p.recipient.assignment.assignmentGeneration = p.source.assignment.assignmentGeneration; },
    (p: typeof f.permit) => { p.recipient.nativePolicy.installationId = p.operationId; },
    (p: typeof f.permit) => { p.recipient.software.manifestSha256 = hash('other software'); },
    (p: typeof f.permit) => { p.expiresAt = '2026-11-16T03:00:00.000Z'; },
  ]) {
    const bad = structuredClone(f.permit);
    mutate(bad);
    assert(!ColdCurrentNativePreparationPermitSchema.safeParse(bad).success);
  }
  const changed = structuredClone(f.signed);
  changed.permit.sourceExclusionSha256 = hash('unowned exclusion');
  assert.throws(() => assertColdCurrentNativePreparationPermit(changed, f.trust, now));
  assert.throws(() => assertColdCurrentNativePreparationPermit({ ...f.signed, signature: 'A'.repeat(86) }, f.trust, now));
  for (const key of ['enrollmentSha256', 'hostUuid', 'vmId', 'operatorManifestSha256', 'cleanRecipientQualificationSha256'] as const) {
    const bad = structuredClone(f.trust);
    bad[key] = key === 'hostUuid' || key === 'vmId' ? id(99) : hash('foreign protected trust');
    assert.throws(() => assertColdCurrentNativePreparationPermit(f.signed, bad, now));
  }
  assert(!ColdCurrentNativeSignedPreparationPermitSchema.safeParse({ ...f.signed, approval: f.permit }).success);
});
test('cold preparation history census keeps exact raw rows and rejects omitted ordering or duplicate namespace aliases', () => {
  const f = preparationFixture(), before = coldCurrentNativePreparationStateDigest(f.state), changed = structuredClone(f.state);
  changed.namespaces[0].files[0].sha256 = hash('rewritten original');
  assert.notEqual(coldCurrentNativePreparationStateDigest(changed), before);
  for (const value of [{ namespaces: [] }, { namespaces: [f.state.namespaces[0], f.state.namespaces[0]] },
  { namespaces: [{ name: 'identity', files: [f.state.namespaces[0].files[0], f.state.namespaces[0].files[0]] }] },
  { namespaces: [{ name: 'identity', files: [{ name: '../foreign', bytes: 1, sha256: hash('alias') }] }] }])
    assert.throws(() => coldCurrentNativePreparationStateDigest(value));
});

test('final cold plan rejects a recipient reusing the genuine source Base64url-text key identity', () => {
  const { plan } = fixture(), bad = structuredClone(plan), textSha = hash(bad.target.publicKey),
    rawSha = createHash('sha256').update(Buffer.from(bad.target.publicKey, 'base64url')).digest('hex');
  assert.notEqual(textSha, rawSha);
  bad.source.publicKeySha256 = textSha;
  const result = ColdCurrentNativePlanSchema.safeParse(bad);
  assert(!result.success);
  assert.deepEqual(result.error.issues.map(issue => issue.message), ['Recipient key must differ from the archived source key']);
});
test('cold preparation refuses same-source recipient or genuine signed same-source issuer in the original source text-hash domain', () => {
  const f = preparationFixture(), now = Date.parse(f.permit.issuedAt), recipientTextSha = hash(f.permit.recipient.publicKey),
    recipientRawSha = createHash('sha256').update(Buffer.from(f.permit.recipient.publicKey, 'base64url')).digest('hex');
  assert.notEqual(recipientTextSha, recipientRawSha);
  const recipientReuse = structuredClone(f.permit);
  recipientReuse.source.publicKeySha256 = recipientTextSha;
  const result = ColdCurrentNativePreparationPermitSchema.safeParse(recipientReuse);
  assert(!result.success);
  assert.deepEqual(result.error.issues.map(issue => issue.message), ['Independent A and recipient/source keys must be distinct']);
  const issuerReuse = structuredClone(f.permit);
  issuerReuse.source.publicKeySha256 = hash(f.trust.issuerPublicKey);
  // The permit shape and signature are genuine: the rejection must compare the
  // actual protected issuer's text-key identity with the captured source domain.
  const signed = f.envelope(ColdCurrentNativePreparationPermitSchema.parse(issuerReuse));
  assert(verify(null, coldCurrentNativePreparationSigningBytes(signed.permit), f.f.issuer.publicKey, Buffer.from(signed.signature, 'base64url')));
  assert.throws(() => assertColdCurrentNativePreparationPermit(signed, f.trust, now));
  const issuerIsRecipient = structuredClone(f.permit);
  issuerIsRecipient.issuerPublicKeySha256 = recipientRawSha;
  assert(!ColdCurrentNativePreparationPermitSchema.safeParse(issuerIsRecipient).success);
});
