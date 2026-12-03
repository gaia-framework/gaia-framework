import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { assertRunContinuationConfiguration } from './RunContinuationConfiguration.js';

describe('Run continuation startup configuration', () => {
  for (const [name, runtime] of Object.entries({
    api: { hostsApi: true, hostsWorkers: false },
    worker: { hostsApi: false, hostsWorkers: true },
    combined: { hostsApi: true, hostsWorkers: true },
  })) {
    it(`requires an explicitly provisioned key for ${name} regardless of provider or approval settings`, () => {
      const config = sinon.createStubInstance(ConfigService);

      for (const key of [undefined, '', 'invalid', 'a'.repeat(63)]) {
        config.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(key);
        assert.throws(() => assertRunContinuationConfiguration(config, runtime), /TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY/);
      }

      const existing = 'AB'.repeat(32);
      config.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(existing);
      assert.doesNotThrow(() => assertRunContinuationConfiguration(config, runtime));
      assert.equal(config.getOptionalString('toolApprovals.providerContinuationEncryptionKey'), existing);
    });
  }

  it('does not require backend continuation authority for a host without API or workers', () => {
    const config = sinon.createStubInstance(ConfigService);

    assert.doesNotThrow(() => assertRunContinuationConfiguration(config, { hostsApi: false, hostsWorkers: false }));
    sinon.assert.notCalled(config.getOptionalString);
  });
});
