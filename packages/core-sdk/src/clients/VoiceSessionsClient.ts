import type { Transport } from '../transport/Transport';
import type { RequestOptions } from '../types';
import type { GetRealtimeProvidersResponse } from '../models/realtime';
import type { VoiceCatalog, VoiceModel, VoiceRecordingSegment, VoiceSessionRecovery, VoiceSessionPage, VoiceEntryReplay } from '../voice/VoiceModels';
import type { VoiceRequestAnswer, VoiceRequestDecision, VoiceRequestReceipt } from '../voice/VoiceModels';
import type { VoiceCompanionDirection, VoiceCompanionDirectionRequest } from '../voice/VoiceCompanion';
import { createApiClientError } from './AuthClient';

export interface VoiceRequestOptions extends RequestOptions { signal?: AbortSignal }

export class VoiceSessionRequestError extends Error {
  constructor(readonly status: number) {
    super(`Voice request failed (${status})`);
  }
}

export class VoiceSessionsClient {
  constructor(private readonly transport: Transport) {}

  async getModels(options?: VoiceRequestOptions): Promise<VoiceCatalog> {
    const response = await this.transport.request('/voice/models', { method: 'GET', signal: options?.signal }, options?.token);

    if (response.status === 404 || response.status === 405)
      return this.legacyCatalog(options);
    if (!response.ok)
      throw new VoiceSessionRequestError(response.status);

    const catalog = await response.json() as VoiceCatalog;

    return {
      ...catalog,
      models: catalog.models.filter(model => model.runtime === 'realtime'
        || model.runtime === 'live' && model.protocolVersion === 1 && model.websocketRoute === '/live')
    };
  }

  async getSession(sessionId: string, options?: VoiceRequestOptions): Promise<VoiceSessionRecovery> {
    return this.read(`/voice/sessions/${encodeURIComponent(sessionId)}`, options);
  }

  /** Ask the configured AI to direct one turn of the caller's active voice session. */
  async decideCompanion(
    sessionId: string,
    input: VoiceCompanionDirectionRequest,
    signal?: AbortSignal
  ): Promise<VoiceCompanionDirection> {
    const path = `/voice/sessions/${encodeURIComponent(sessionId)}/companion-direction`;
    const body = {
      ...input,
      recent: input.recent?.map(({ gesture, face }) => ({ gesture, face })),
    };
    if (input.previous) {
      const { gesture, face, mood, style, delivery } = input.previous;
      body.previous = { gesture, face, mood, style, delivery };
    }
    const response = await this.transport.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok)
      throw new VoiceSessionRequestError(response.status);

    return response.json();
  }

  async answerRequest(
    sessionId: string,
    requestId: string,
    input: VoiceRequestAnswer,
    options?: VoiceRequestOptions
  ): Promise<VoiceRequestReceipt> {
    return this.updateRequest(sessionId, requestId, 'clarifications', input, options);
  }

  async cancelRequest(
    sessionId: string,
    requestId: string,
    input: VoiceRequestDecision,
    options?: VoiceRequestOptions
  ): Promise<VoiceRequestReceipt> {
    return this.updateRequest(sessionId, requestId, 'cancel', input, options);
  }

  private async updateRequest(
    sessionId: string,
    requestId: string,
    operation: string,
    input: VoiceRequestDecision,
    options?: VoiceRequestOptions
  ): Promise<VoiceRequestReceipt> {
    const response = await this.transport.request(`/voice/sessions/${encodeURIComponent(sessionId)}/requests/${encodeURIComponent(requestId)}/${operation}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: options?.signal,
    }, options?.token);

    if (!response.ok)
      throw await createApiClientError(response, 'Unable to update voice request');

    return response.json();
  }

  async listSessions(conversationId: string, before?: string, options?: VoiceRequestOptions & { pendingOnly?: boolean }): Promise<VoiceSessionPage> {
    const query = new URLSearchParams({ conversationId });

    if (options?.pendingOnly) query.set('pendingOnly', 'true');

    if (before)
      query.set('before', before);

    const response = await this.transport.request(`/voice/sessions?${query}`, { method: 'GET', signal: options?.signal }, options?.token);

    if (response.status === 404 || response.status === 405)
      return { sessions: [] };
    if (!response.ok)
      throw new VoiceSessionRequestError(response.status);

    return response.json();
  }

  async getRecordings(
    sessionId: string,
    options?: VoiceRequestOptions
  ): Promise<{ status?: string; recordings: VoiceRecordingSegment[] }> {
    return this.read(`/voice/sessions/${encodeURIComponent(sessionId)}/recordings`, options);
  }

  async getEntryReplay(sessionId: string, entryId: string, options?: VoiceRequestOptions): Promise<VoiceEntryReplay> {
    return this.read(`/voice/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/replay`, options);
  }

  /** Original message WAV through GAIA's authorized media route, never a browser fetch to object storage. */
  async exportEntryRecording(
    sessionId: string,
    entryId: string,
    output: WritableStream<Uint8Array>,
    options?: VoiceRequestOptions
  ): Promise<void> {
    try {
      const replay = await this.getEntryReplay(sessionId, entryId, options);

      if (replay.sessionId !== sessionId || replay.entryId !== entryId || replay.scope !== 'message'
        || !['available', 'partial'].includes(replay.status) || !replay.mediaId)
        throw new Error('Original message audio is unavailable');

      const response = await this.transport.request(`/media/${encodeURIComponent(replay.mediaId)}/audio/download`,
        { method: 'GET', signal: options?.signal }, options?.token);

      if (!response.ok || !response.body)
        throw new VoiceSessionRequestError(response.status);

      let bytes = 0;
      const bounded = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.byteLength;

          if (bytes > 14_400_044)
            throw new Error('Message recording exceeds the download limit');

          controller.enqueue(chunk);
        }
      });

      await response.body.pipeThrough(bounded).pipeTo(output, { signal: options?.signal });
    } catch (error) {
      await output.abort().catch(() => undefined);

      throw error;
    }
  }

  /** Stream ZIP entries and their timing manifest without buffering the entire call. */
  async exportRecordings(
    sessionId: string,
    kind: 'assistant' | 'full_call',
    output: WritableStream<Uint8Array>,
    options?: VoiceRequestOptions
  ): Promise<void> {
    try {
      const response = await this.transport.request(`/voice/sessions/${encodeURIComponent(sessionId)}/recordings/export?kind=${kind}`,
        { method: 'GET', signal: options?.signal }, options?.token);

      if (!response.ok || !response.body)
        throw new VoiceSessionRequestError(response.status);

      await response.body.pipeTo(output, { signal: options?.signal });
    } catch (error) {
      await output.abort().catch(() => undefined);

      throw error;
    }
  }

  async uploadImage(sessionId: string, dataUrl: string, options?: VoiceRequestOptions): Promise<{ mediaId: string }> {
    const response = await this.transport.request(`/voice/sessions/${encodeURIComponent(sessionId)}/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl }),
      signal: options?.signal,
    }, options?.token);

    if (!response.ok)
      throw new VoiceSessionRequestError(response.status);

    return response.json();
  }

  private async read<T>(path: string, options?: VoiceRequestOptions): Promise<T> {
    const response = await this.transport.request(path, { method: 'GET', signal: options?.signal }, options?.token);

    if (!response.ok)
      throw new VoiceSessionRequestError(response.status);

    return response.json();
  }

  private async legacyCatalog(options?: VoiceRequestOptions): Promise<VoiceCatalog> {
    const response = await this.transport.request('/realtime/providers', { method: 'GET', signal: options?.signal }, options?.token);

    if (!response.ok)
      throw new VoiceSessionRequestError(response.status);

    const legacy = await response.json() as GetRealtimeProvidersResponse;

    return {
      protocolVersions: [],
      models: legacy.providers.flatMap(provider => provider.models.map((model): VoiceModel => ({
        id: `${provider.name}:${model.id}`,
        displayName: model.displayName,
        provider: provider.name,
        providerModel: model.id,
        runtime: 'realtime',
        protocolVersion: 0,
        websocketRoute: '/realtime',
        voices: provider.voices,
        defaultVoice: provider.defaultVoice,
        isDefault: model.id === provider.defaultModel,
        audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
        capabilities: {
          continuousAudio: false,
          delegatedWork: false,
          textContext: true,
          assistantRecording: true,
          fullCallRecording: false
        },
        availability: { configured: provider.enabled, access: 'unverified' },
      })))
    };
  }
}
