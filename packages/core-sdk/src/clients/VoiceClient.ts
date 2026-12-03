import type { CreateVoiceParams } from '../models/speech/requests/SpeechRequests';
import {
  GetVoicesResponse,
  OwnedVoice,
  VoiceCloningCapabilities,
} from '../models/speech/responses/SpeechResponses';
import { Transport } from '../transport';
import { RequestOptions } from '../types';

export class VoiceClient {
  constructor(private readonly transport: Transport) {}

  async getVoices(options?: RequestOptions): Promise<GetVoicesResponse> {
    const response = await this.transport.request(
      '/voices',
      {
        method: 'GET',
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to get voices: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async getOwnedVoices(options?: RequestOptions): Promise<{ voices: OwnedVoice[] }> {
    const response = await this.transport.request(
      '/voices/mine',
      {
        method: 'GET',
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) throw new Error('Could not load your voices.');
    return response.json();
  }

  async getCloningCapabilities(options?: RequestOptions): Promise<VoiceCloningCapabilities> {
    const response = await this.transport.request(
      '/voices/cloning',
      {
        method: 'GET',
        signal: options?.signal,
      },
      options?.token,
    );

    // Older servers do not advertise cloning capabilities. Do not guess availability.
    if (response.status === 404) return { available: false, provider: 'elevenlabs' };
    if (!response.ok) throw new Error('Could not check voice cloning availability.');
    return response.json();
  }

  async deleteVoice(id: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(
      `/voices/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) throw new Error('Could not delete your voice. Refresh before trying again.');
  }

  async cloneVoice(params: CreateVoiceParams, options?: RequestOptions): Promise<void> {
    await this.createVoice(params, options);
  }

  async createVoice(params: CreateVoiceParams, options?: RequestOptions): Promise<OwnedVoice> {
    const samples = params.files ?? (params.file ? [params.file] : []);
    if (samples.length < 1 || samples.length > 3) throw new RangeError('Supply one to three voice samples.');
    const formData = new FormData();
    if (params.name !== undefined) formData.append('name', params.name);
    formData.append('description', params.description);
    for (const sample of samples) formData.append('files', sample, sample.name);
    params.labels && formData.append('labels', params.labels);
    params.provider && formData.append('provider', params.provider);

    const response = await this.transport.request(
      '/voices/clone',
      {
        method: 'POST',
        body: formData,
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) {
      if (response.status === 413) {
        const body: unknown = await response.json().catch(() => null);
        if (body && typeof body === 'object' && 'code' in body && body.code === 'voice_upload_too_large' &&
          'error' in body && typeof body.error === 'string') {
          throw new Error(body.error);
        }
        throw new Error('Voice sample upload is too large. Reduce the sample size or contact your server administrator.');
      }
      throw new Error(
        response.status === 409
          ? 'You already have a voice with this name.'
          : 'Voice creation could not be confirmed. Refresh My voices before trying again.',
      );
    }

    return response.json();
  }
}
