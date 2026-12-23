import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type { GetRealtimeProvidersResponse } from "@gaia-framework/browser-sdk";
import type { VoiceCompanionDirectionRequest, VoiceRequestAnswer, VoiceRequestDecision } from '@gaia-framework/browser-sdk';

export class RealtimeService {
  private readonly imagePreviews = new Map<string, { mediaId: string; type: string; data: string }>();

  constructor(private readonly client: GaiaFrameworkClient) {
  }

  async listProviders(): Promise<GetRealtimeProvidersResponse> {
    return this.client.realtime.getProviders();
  }

  async listModels(signal?: AbortSignal) {
    return this.client.voiceSessions.getModels({ signal });
  }

  decideCompanion(sessionId: string, request: VoiceCompanionDirectionRequest, signal: AbortSignal) {
    return this.client.voiceSessions.decideCompanion(sessionId, request, signal);
  }

  async getVoiceSession(sessionId: string, signal?: AbortSignal) {
    return this.client.voiceSessions.getSession(sessionId, { signal });
  }

  async answerVoiceRequest(sessionId: string, requestId: string, input: VoiceRequestAnswer) {
    return this.client.voiceSessions.answerRequest(sessionId, requestId, input);
  }

  async cancelVoiceRequest(sessionId: string, requestId: string, input: VoiceRequestDecision) {
    return this.client.voiceSessions.cancelRequest(sessionId, requestId, input);
  }

  async listVoiceSessions(conversationId: string, before?: string, signal?: AbortSignal, pendingOnly = false) {
    return this.client.voiceSessions.listSessions(conversationId, before, { signal, ...(pendingOnly && { pendingOnly }) });
  }

  async getRecordings(sessionId: string, signal?: AbortSignal) {
    return this.client.voiceSessions.getRecordings(sessionId, { signal });
  }

  async getEntryReplay(sessionId: string, entryId: string, signal?: AbortSignal) {
    return this.client.voiceSessions.getEntryReplay(sessionId, entryId, { signal });
  }

  async exportRecordings(
    sessionId: string,
    kind: 'assistant' | 'full_call',
    output: WritableStream<Uint8Array>,
    signal?: AbortSignal
  ) {
    return this.client.voiceSessions.exportRecordings(sessionId, kind, output, { signal });
  }

  async exportEntryRecording(
    sessionId: string,
    entryId: string,
    output: WritableStream<Uint8Array>,
    signal?: AbortSignal
  ) {
    return this.client.voiceSessions.exportEntryRecording(sessionId, entryId, output, { signal });
  }

  async uploadVoiceImage(sessionId: string, dataUrl: string, signal?: AbortSignal) {
    const uploaded = await this.client.voiceSessions.uploadImage(sessionId, dataUrl, { signal });

    if (!signal?.aborted) {
      // Reuse the local bytes only after upload and message persistence succeed.
      // Bound retained drafts to one message; history still uses authorized Media delivery.
      this.imagePreviews.set(`${sessionId}:${uploaded.mediaId}`, {
        mediaId: uploaded.mediaId,
        type: dataUrl.slice(5, dataUrl.indexOf(';')),
        data: dataUrl,
      });

      while (this.imagePreviews.size > 4)
        this.imagePreviews.delete(this.imagePreviews.keys().next().value!);
    }

    return uploaded;
  }

  takeVoiceImagePreview(sessionId: string, mediaId: string) {
    const key = `${sessionId}:${mediaId}`;
    const preview = this.imagePreviews.get(key);
    this.imagePreviews.delete(key);

    return preview;
  }
}
