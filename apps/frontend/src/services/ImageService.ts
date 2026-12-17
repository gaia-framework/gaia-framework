import { GaiaFrameworkClient, type EditImageParams, type ImageEditingCapabilities } from '@gaia-framework/browser-sdk';
import { convertFileToBase64 } from '../utils/fileUtils';

export function availableMaskEditors(capabilities: ImageEditingCapabilities | undefined, inputCount: number) {
  if (!capabilities?.enabled || !capabilities.limits || inputCount > capabilities.limits.maxInputImages) return [];
  return capabilities.models.filter(editor => editor.supportsMask && inputCount <= editor.maxInputImages);
}

export class ImageService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  getEditingCapabilities(signal?: AbortSignal) {
    return this.client.images.getEditingCapabilities({ signal });
  }

  editImage(params: EditImageParams, idempotencyKey: string, signal: AbortSignal) {
    return this.client.images.editImage(params, { idempotencyKey, signal });
  }

  async preparePaintedSelection(sourceId: string, png: Blob, model: string, inputCount: number, signal: AbortSignal) {
    const capabilities = await this.getEditingCapabilities(signal);
    if (!availableMaskEditors(capabilities, inputCount).some(editor => editor.id === model)) {
      throw new Error('The selected editor cannot use this painted area.');
    }
    const { data } = await convertFileToBase64(png);
    signal.throwIfAborted();
    const maskUrl = `data:image/png;base64,${data}`;
    const { mediaId } = await this.client.images.uploadEditMask(sourceId, maskUrl, { signal });
    return {
      selection: { model, maskSourceMediaId: sourceId, maskMediaId: mediaId },
      preview: { maskMediaId: mediaId, maskUrl },
    };
  }

  async generateImage(prompt: string): Promise<string[]> {
    const response = await this.client.images.generateImage({ prompt });
    return response.images;
  }
}
