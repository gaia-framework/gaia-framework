import { injectable, multiInject } from 'inversify';
import CoreTypes from '../../../di/types.js';
import { ImageEditingError } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditingProvider, ImageEditingProviderFactory } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';

@injectable()
export class ImageEditingProviderFactoryImpl implements ImageEditingProviderFactory {
  constructor(@multiInject(CoreTypes.ImageEditingProvider) private readonly providers: ImageEditingProvider[]) {}
  getModels() { return this.providers.flatMap(provider => provider.getModels()); }
  getProvider(model: string): ImageEditingProvider {
    const provider = this.providers.find(candidate => candidate.getModels().some(info => info.id === model));
    if (!provider) throw new ImageEditingError('image_edit_unavailable', 'The selected image editor is not configured and available.', 503);
    return provider;
  }
}
