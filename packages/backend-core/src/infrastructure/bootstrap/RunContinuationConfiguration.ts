import type { ConfigService } from '@gaia-framework/config';
import type { GaiaRuntimeProfile } from '../runtime/GaiaRuntimeProfile.js';

/** Validate execution authority before connecting storage or starting providers. Media has its own bootstrap. */
export function assertRunContinuationConfiguration(
  config: ConfigService,
  runtime: Pick<GaiaRuntimeProfile, 'hostsApi' | 'hostsWorkers'>,
): void {
  if (!runtime.hostsApi && !runtime.hostsWorkers) return;

  const key = config.getOptionalString('toolApprovals.providerContinuationEncryptionKey');

  if (!key || !/^[a-fA-F0-9]{64}$/.test(key)) {
    throw new Error(
      'Checkpointed task execution requires a stable 64-character hexadecimal continuation encryption key. '
      + 'Before starting API or Run workers, set TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY '
      + '(toolApprovals.providerContinuationEncryptionKey) to the same persisted secret on every replica. '
      + 'For a new installation or an upgrade without a key, generate one with gaia utils generate-continuation-key '
      + 'and save it in your secret store. Preserve any existing key; never regenerate it on restart.',
    );
  }
}
