import assert from 'node:assert/strict';
import test from 'node:test';
import {
  main,
  COLD_AUTHORITY_HELP,
  parseInitialColdAuthorityStartup,
  requireColdDeploymentInvocation
} from './RunRecoveryDeployment.js';

function initial() {
  const ref = (name: string, bytes = 1024) => ({ path: '/etc/gaia/recovery/' + name, sha256: 'a'.repeat(64), bytes });
  return {
    version: 2,
    role: 'independent-cold-authority-initial-source-enrollment',
    bootstrapEnrollment: ref('bootstrap.json', 262144),
    staticEnrollment: {
      reference: { path: '/etc/gaia/recovery/static.json', sha256: 'b'.repeat(64) },
      bytes: 262144,
      original: { dev: '1', ino: '2', ctimeNs: '3', mtimeNs: '4', uid: 0, gid: 0, mode: 0o400, nlink: 1 }
    },
    sourceRuntimeDirectory: { path: '/var/lib/gaia-recovery/runtime', device: '1', inode: '3' },
    store: {
      root: '/var/lib/gaia-recovery/store',
      device: '1',
      inode: '4',
      ledgerDirectory: '/var/lib/gaia-recovery/ledger'
    },
    catalogDirectory: '/var/lib/gaia-recovery/catalog',
    certificates: {
      fence: ref('fence.pem'),
      snapshotCapture: ref('capture.pem'),
      snapshotRead: ref('read.pem'),
      authority: ref('authority.pem')
    },
    issuerKey: ref('issuer.pem'),
    tls: { ca: ref('ca.pem'), server: ref('server.pem') },
    listen: { writerAddress: '10.60.0.4', deliveryAddress: '10.60.0.5', issuerAddress: '10.60.0.6' }
  };
}
test('independent A has one explicit effectful entry and help is an import-safe no-input operation', async (context) => {
  assert.doesNotThrow(() => requireColdDeploymentInvocation(['--run-cold-authority']));
  for (const argv of [
    [],
    ['--run'],
    ['--capture'],
    ['--restore'],
    ['--run-cold-authority', '--retry'],
    ['--run-cold-authority', 'config.json']
  ]) {
    assert.throws(() => requireColdDeploymentInvocation(argv));
    await assert.rejects(main(argv));
  }
  let text = '';
  context.mock.method(process.stdout, 'write', (chunk: unknown, callback?: (error?: Error | null) => void) => {
    text += String(chunk);
    callback?.();
    return true;
  });
  await main(['--help']);
  assert.equal(text, COLD_AUTHORITY_HELP);
  assert(text.includes('explicit authenticated restore-input staging') && text.includes('No implicit restore'));
  context.mock.restoreAll();
});
test('same original initial entry accepts only a bounded optional protected capture instruction, never prospective semantic or R facts', async () => {
  const original = initial();
  assert.deepEqual(await parseInitialColdAuthorityStartup(original), original);
  const input = {
    ...original,
    captureInstruction: { path: '/etc/gaia/recovery/physical-capture.json', bytes: 65536, sha256: 'c'.repeat(64) }
  };
  const parsed = await parseInitialColdAuthorityStartup(input);
  assert.deepEqual(parsed, input);
  assert(Object.isFrozen(parsed));
  for (const mutate of [
    (v: typeof input) => {
      v.captureInstruction.bytes = 65537;
    },
    (v: typeof input) => {
      v.captureInstruction.path = v.issuerKey.path;
    },
    (v: typeof input) => {
      v.captureInstruction.path = v.catalogDirectory + '/input.json';
    },
    (v: typeof input) => {
      Reflect.set(v, 'recipient', { bootId: 'invented' });
    },
    (v: typeof input) => {
      Reflect.set(v, 'semanticRootSha256', 'f'.repeat(64));
    }
  ]) {
    const changed = structuredClone(input);
    mutate(changed);
    await assert.rejects(parseInitialColdAuthorityStartup(changed));
  }
});

test('whole transform startup selection is closed intended material DATA, never recipient boot/preparation/admission', async () => {
  const { CurrentWholeTransformInputsSchema, CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES } =
    await import('./deployment/RecoveryDeploymentPlan.js');
  const ref = (name: string) => ({ path: '/etc/gaia/recovery/' + name, bytes: 32, sha256: 'a'.repeat(64) }),
    input = {
      version: 1,
      profile: 'gaia-current-whole-deployment-transform-inputs-v1',
      recipientEndpoint: 'wss://recipient.example.test/machine',
      recipientKey: ref('key.pem'),
      recipientTls: ref('tls.json'),
      recipientBlobKey: ref('blob.key')
    };
  assert.deepEqual(CurrentWholeTransformInputsSchema.parse(input), input);
  assert.deepEqual(CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES, ['recipientKey', 'recipientTls', 'recipientBlobKey']);
  for (const mutate of [
    (value: typeof input) => {
      Reflect.set(value, 'bootId', '00000000-0000-4000-8000-000000000001');
    },
    (value: typeof input) => {
      Reflect.set(value, 'nativePreparationResult', ref('future.json'));
    },
    (value: typeof input) => {
      Reflect.set(value, 'admissionGranted', true);
    },
    (value: typeof input) => {
      value.recipientKey.path = value.recipientBlobKey.path;
    },
    (value: typeof input) => {
      value.recipientEndpoint = 'ws://recipient.example.test/machine';
    }
  ]) {
    const changed = structuredClone(input);
    mutate(changed);
    assert.equal(CurrentWholeTransformInputsSchema.safeParse(changed).success, false);
  }
  const { assertOriginalWholeTransformStartupMaterials } = await import('./RunRecoveryDeployment.js');
  let accessed = false;
  const fake = new Proxy(new Map(), {
    get() {
      accessed = true;
      throw new Error('caller getter');
    }
  });
  await assert.rejects(assertOriginalWholeTransformStartupMaterials(fake));
  assert.equal(accessed, false);
});
