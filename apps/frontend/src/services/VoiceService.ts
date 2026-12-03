import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import type { GetVoicesResponse, OwnedVoice } from '@gaia-framework/browser-sdk';

export class VoiceService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  async listVoices(): Promise<GetVoicesResponse> {
    return this.client.voice.getVoices();
  }

  async listOwnedVoices(signal?: AbortSignal) {
    return this.client.voice.getOwnedVoices({ signal });
  }

  async cloningCapabilities(signal?: AbortSignal) {
    return this.client.voice.getCloningCapabilities({ signal });
  }

  async deleteVoice(id: string) {
    return this.client.voice.deleteVoice(id);
  }

  async cloneVoice(
    name: string,
    description: string,
    file: File,
    labels?: string,
    provider?: string,
  ): Promise<OwnedVoice> {
    return this.client.voice.createVoice({
      name,
      description,
      file,
      labels,
      provider,
    });
  }
}
