import type { VoicePendingRequest } from '@gaia-framework/browser-sdk';

/** Events and recovery snapshots can cross in flight; request revisions define their order. */
export function mergeVoiceRequests(
  previous: VoicePendingRequest[],
  incoming: VoicePendingRequest[]
): VoicePendingRequest[] {
  const current = new Map(previous.map(request => [request.id, request]));

  for (const request of incoming) {
    const before = current.get(request.id);

    if (!before || request.revision > before.revision)
      current.set(request.id, request);
  }

  return [...current.values()];
}
