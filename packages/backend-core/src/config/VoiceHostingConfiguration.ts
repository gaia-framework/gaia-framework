import type { ConfigService } from '@gaia-framework/config';
import type { RefinementCtx } from 'zod';

interface VoiceMediaWorkerFlags {
  gptLiveEnabled?: boolean;
  familiarEnabled?: boolean;
  googleEnabled?: boolean;
  metaEnabled?: boolean;
  gptLiveRollback?: boolean;
}

interface VoiceHostingConfiguration {
  ai?: { speech?: { live?: {
    enabled?: boolean;
    familiar?: { enabled?: boolean };
    google?: { enabled?: boolean };
    meta?: { enabled?: boolean };
  } } };
  voiceMedia: {
    primaryWebSocketRollback: boolean;
    worker: { mode: 'inline' | 'supervised' | 'external' };
  };
  runtime: { deploymentMode: string; processRole: string };
  database: { type: string; sqlite?: { filename: string } };
}

function requiresVoiceMediaWorker(flags: VoiceMediaWorkerFlags): boolean {
  return flags.googleEnabled === true || flags.metaEnabled === true || flags.familiarEnabled === true
    || (flags.gptLiveEnabled === true && !flags.gptLiveRollback);
}

export function requiresConfiguredVoiceMediaWorker(config: ConfigService): boolean {
  return requiresVoiceMediaWorker({
    gptLiveEnabled: config.getOptionalBoolean('ai.speech.live.enabled'),
    googleEnabled: config.getOptionalBoolean('ai.speech.live.google.enabled'),
    metaEnabled: config.getOptionalBoolean('ai.speech.live.meta.enabled'),
    familiarEnabled: config.getOptionalBoolean('ai.speech.live.familiar.enabled'),
    gptLiveRollback: config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback'),
  });
}

/** Configuration invariants apply before opening listeners or loading native libraries. */
export function validateVoiceHostingConfiguration(
  config: VoiceHostingConfiguration,
  context: RefinementCtx
): void {
  const live = config.ai?.speech?.live;
  const flags = {
    gptLiveEnabled: live?.enabled,
    googleEnabled: live?.google?.enabled,
    metaEnabled: live?.meta?.enabled,
    familiarEnabled: live?.familiar?.enabled,
    gptLiveRollback: config.voiceMedia.primaryWebSocketRollback,
  };

  if (!requiresVoiceMediaWorker(flags))
    return;

  const mode = config.voiceMedia.worker.mode;
  const { deploymentMode, processRole } = config.runtime;

  if (deploymentMode === 'distributed' && mode !== 'external') {
    context.addIssue({
      code: 'custom',
      path: ['voiceMedia', 'worker', 'mode'],
      message: 'Distributed Live voice requires external media workers; API and ordinary workers cannot host native media.'
    });
  }

  if (mode === 'inline' && (deploymentMode !== 'standalone' || processRole === 'api')) {
    context.addIssue({
      code: 'custom',
      path: ['voiceMedia', 'worker', 'mode'],
      message: 'Inline voice runs on the combined API in a standalone deployment.'
    });
  }

  const filename = config.database.sqlite?.filename ?? ':memory:';
  const memoryDatabase = isMemorySqliteFilename(filename);

  if (mode !== 'inline' && config.database.type === 'sqlite' && memoryDatabase) {
    context.addIssue({
      code: 'custom',
      path: ['database', 'sqlite', 'filename'],
      message: 'Voice media in another process cannot share SQLite :memory:. Use inline voice, a shared SQLite file for supervised voice, or PostgreSQL.'
    });
  }
}

export function isMemorySqliteFilename(filename: string): boolean {
  return filename === ':memory:' || filename.includes('mode=memory');
}
