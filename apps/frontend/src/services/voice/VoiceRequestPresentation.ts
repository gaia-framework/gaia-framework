import type { VoicePendingRequest } from '@gaia-framework/browser-sdk';
import { mergeVoiceRequests } from '../../utils/voice/voiceRequests';

export type PresentedVoiceRequest = { sessionId: string; conversationId: string; request: VoicePendingRequest };

let snapshot: PresentedVoiceRequest[] = [];
const listeners = new Set<() => void>();
export const voiceRequestPresentation = {
  subscribe(listener: () => void) {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: () => snapshot,
  update(conversationId: string, sessionId: string, incoming: VoicePendingRequest[]) {
    const previous = snapshot.filter(value => value.sessionId === sessionId);
    const merged = mergeVoiceRequests(previous.map(value => value.request), incoming);

    if (merged.length === previous.length && merged.every((request, index) => request === previous[index].request))
      return;

    snapshot = [
      ...snapshot.filter(value => value.sessionId !== sessionId),
      ...merged.map(request => ({ conversationId, sessionId, request }))
    ];
    listeners.forEach(listener => listener());
  },
};
