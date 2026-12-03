export interface VoiceToolReceipt {
  resourceId: string;
  revision: number;
  confirmation: string;
}

/** The reader must return a user-visible snapshot for this conversation only. */
export type VoiceResourceScope = { userId: string; conversationId: string; signal: AbortSignal };
export type VoiceResourceReader = (scope: VoiceResourceScope) =>
  VoiceToolReceipt | undefined | Promise<VoiceToolReceipt | undefined>;

export function readVoiceToolReceipt(value: unknown, minimumRevision = 1): VoiceToolReceipt | undefined {
  if (!value || typeof value !== 'object') return undefined;

  const { resourceId, revision, confirmation } = value as Record<string, unknown>;
  if (typeof resourceId !== 'string' || !/^[a-z\d_-][a-z\d_.:-]{0,95}$/i.test(resourceId)
    || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < minimumRevision
    || typeof confirmation !== 'string' || !confirmation.trim() || confirmation.length > 240) return undefined;

  return { resourceId, revision, confirmation: confirmation.trim() };
}
