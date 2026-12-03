import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';

export class ImageService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  getEditingCapabilities(signal?: AbortSignal) {
    return this.client.images.getEditingCapabilities({ signal });
  }

  async generateImage(prompt: string): Promise<string[]> {
    const response = await this.client.images.generateImage({ prompt });
    return response.images;
  }
}
