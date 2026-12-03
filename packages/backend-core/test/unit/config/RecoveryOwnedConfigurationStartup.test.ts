import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigReader } from '@gaia-framework/config';
import {
  createConfigService, withOriginalBackendConfigurationObservation, assertOriginalBackendConfigurationObservation,
  assertCompletedBackendConfigurationStartup, serializeOriginalBackendConfigurationObservation,
  type OriginalBackendConfigurationObservation
} from '../../../src/config/config.js';
import {
  RecoverySourceConfigurationClient, configurationRequiresRecoveryAuthority,
  prepareRecoveryOwnedConfigurationStartup, assertOriginalRecoveryOwnedConfigurationStartup,
  originalRecoveryOwnedConfigurationClient
} from '../../../src/shared/runtime/RecoverySourceConfigurationClient.js';

function configuredInput(port: number, role: 'source' | 'recipient' = 'source') {
  return {
    port, objectStorage: {
      enabled: true, provider: 'azure', azure: {
        mode: 'recovery-owned', accountName: role === 'source' ? 'syntheticsource' : 'syntheticrecipient',
        accountKey: 'SYNTHETIC_TEST_ONLY', container: 'private', recoveryOwned: {
          sourceAccount: 'syntheticsource', recipientAccount: 'syntheticrecipient',
          role, enrollmentId: '11111111-1111-4111-8111-111111111111', generation: '1', writerOrigin: 'https://writer.example.com',
          readOrigin: 'https://read.example.com', containers: 'private', allowedReadOrigins: 'https://read.example.com',
          serverCertificateSha256: 'a'.repeat(64), tlsCa: 'SYNTHETIC', tlsCertificate: 'SYNTHETIC', tlsPrivateKey: 'SYNTHETIC'
        }
      }
    }
  };
}

describe('recovery-owned configuration startup ordering and original task custody', () => {
  afterEach(() => sinon.restore());
  it('ordinary/default/inactive providers preserve the no-issuer-I/O path', async () => {
    const opening = sinon.stub(RecoverySourceConfigurationClient, 'fromProtectedInstallation').callsFake(() => {
      throw new Error('TEST ordinary provider must never open authority');
    });
    for (const input of [{ port: 57301 }, { port: 57302, objectStorage: { enabled: true, provider: 'azure', azure: { mode: 'cloud', accountName: 'syntheticnormal', accountKey: 'SYNTHETIC', container: 'private' } } },
    { port: 57303, nodeEnv: 'test', objectStorage: { enabled: true, provider: 'azure', azure: { mode: 'azurite', container: 'private' } } },
    { port: 57304, objectStorage: { enabled: false, provider: 'azure', azure: { mode: 'recovery-owned' } } },
    { port: 57305, objectStorage: { enabled: false, provider: 'filesystem', azure: { mode: 'recovery-owned' } } }]) {
      const config = createConfigService(input);
      assert.equal(configurationRequiresRecoveryAuthority(config), false);
      await prepareRecoveryOwnedConfigurationStartup(config);
      assertOriginalRecoveryOwnedConfigurationStartup(config);
    }
    sinon.assert.notCalled(opening);
  });
  it('active recovery mode cannot construct synchronous services before its genuine task settles', () => {
    const config = createConfigService(configuredInput(57306));
    assert.equal(configurationRequiresRecoveryAuthority(config), true);
    assert.throws(() => assertOriginalRecoveryOwnedConfigurationStartup(config), /SAME genuine/);
    assert.throws(() => originalRecoveryOwnedConfigurationClient(config), /SAME genuine/);
  });
  it('concurrent and later callers retain exactly the original rejected task without a second installation or upload', async () => {
    const sentinel = new Error('TEST original protected-installation acquisition refused');
    const opening = sinon.stub(RecoverySourceConfigurationClient, 'fromProtectedInstallation').throws(sentinel);
    const config = createConfigService(configuredInput(57307)), first = prepareRecoveryOwnedConfigurationStartup(config);
    const second = prepareRecoveryOwnedConfigurationStartup(config);
    assert.equal(first, second);
    await assert.rejects(first, error => {
      assert(error instanceof Error);
      assert.equal(error.message, 'Original recovery-owned configuration startup refused');
      assert.equal('originalErrorRetained' in error && error.originalErrorRetained, true);
      return true;
    });
    const afterCleanup = prepareRecoveryOwnedConfigurationStartup(config);
    assert.equal(afterCleanup, first);
    await assert.rejects(afterCleanup);
    sinon.assert.calledOnce(opening);
    assert.throws(() => assertOriginalRecoveryOwnedConfigurationStartup(config), /SAME genuine/);
  });
  it('an untracked package reader cannot trigger protected installation or source upload', async () => {
    const opening = sinon.stub(RecoverySourceConfigurationClient, 'fromProtectedInstallation').throws(new Error('must not enter'));
    const foreign = createConfigService(new ConfigReader(configuredInput(57308)));
    const task = prepareRecoveryOwnedConfigurationStartup(foreign);
    await assert.rejects(task, /startup refused/);
    assert.equal(prepareRecoveryOwnedConfigurationStartup(foreign), task);
    sinon.assert.notCalled(opening);
  });
  it('recipient configuration has its own retained task and never inherits a completed source readiness flag', async () => {
    const opening = sinon.stub(RecoverySourceConfigurationClient, 'fromProtectedInstallation').throws(new Error('TEST no protected native installation'));
    const source = createConfigService(configuredInput(57309, 'source')), recipient = createConfigService(configuredInput(57310, 'recipient'));
    const left = prepareRecoveryOwnedConfigurationStartup(source), right = prepareRecoveryOwnedConfigurationStartup(recipient);
    assert.notEqual(left, right);
    await Promise.all([assert.rejects(left), assert.rejects(right)]);
    sinon.assert.calledOnce(opening);
    assert.throws(() => assertOriginalRecoveryOwnedConfigurationStartup(source), /SAME genuine/);
    assert.throws(() => assertOriginalRecoveryOwnedConfigurationStartup(recipient), /SAME genuine/);
  });
});


describe('configuration provenance scope and completed read-only startup', () => {
  afterEach(() => sinon.restore());
  it('ordinary and inactive object factories do not retain recovery provenance', async () => {
    for (const input of [{ port: 57481 }, { port: 57482, objectStorage: { enabled: false, provider: 'azure', azure: { mode: 'recovery-owned' } } }]) {
      const config = createConfigService(input);
      await assert.rejects(withOriginalBackendConfigurationObservation(config, async () => undefined), /provenance/);
    }
  });
  it('completed read-only bookend binds the same successful immutable origin without reopening a producer loan', async () => {
    const config = createConfigService(configuredInput(57483));
    let loan!: OriginalBackendConfigurationObservation;
    await withOriginalBackendConfigurationObservation(config, async value => {
      loan = value;
      assertOriginalBackendConfigurationObservation(value);
      assert.throws(() => assertCompletedBackendConfigurationStartup(config, value), /provenance/);
    });
    assertCompletedBackendConfigurationStartup(config, loan);
    assert.throws(() => assertOriginalBackendConfigurationObservation(loan), /provenance/);
    assert.throws(() => serializeOriginalBackendConfigurationObservation(loan), /provenance/);
    assert.throws(() => assertCompletedBackendConfigurationStartup(createConfigService(configuredInput(57484)), loan), /provenance/);
  });
  it('a failed producer has no completed bookend, and current environment drift refuses after successful closure', async () => {
    const name = 'GAIA_TEST_COMPLETED_CONFIGURATION_BOOKEND', previous = process.env[name];
    process.env[name] = 'original';
    try {
      const failed = createConfigService(configuredInput(57485));
      let bad!: OriginalBackendConfigurationObservation;
      await assert.rejects(withOriginalBackendConfigurationObservation(failed, async value => {
        bad = value;
        throw new Error('SYNTHETIC_BODY_REFUSED');
      }));
      assert.throws(() => assertCompletedBackendConfigurationStartup(failed, bad), /provenance/);
      const config = createConfigService(configuredInput(57486));
      let good!: OriginalBackendConfigurationObservation;
      await withOriginalBackendConfigurationObservation(config, async value => { good = value; });
      process.env[name] = 'changed';
      assert.throws(() => assertCompletedBackendConfigurationStartup(config, good), /provenance/);
    } finally { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; }
  });
});
