import type { RefinementCtx } from 'zod';

interface VoiceHostingConfiguration {
  ai?: { speech?: { live?: { enabled?: boolean; familiar?: { enabled?: boolean } } } };
  voiceMedia: {
    primaryWebSocketRollback: boolean;
    worker: { mode: 'inline' | 'supervised' | 'external' };
  };
  runtime: { deploymentMode: string; processRole: string };
  database: { type: string; sqlite?: { filename: string } };
}

/** Configuration invariants apply before opening listeners or loading native libraries. */
export function validateVoiceHostingConfiguration(
  config: VoiceHostingConfiguration,
  context: RefinementCtx
): void {
  const live = config.ai?.speech?.live;
  if (!live?.familiar?.enabled && (!live?.enabled || config.voiceMedia.primaryWebSocketRollback))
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
