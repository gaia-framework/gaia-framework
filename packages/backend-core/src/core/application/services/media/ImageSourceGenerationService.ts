import { inject, injectable } from 'inversify';
import type { ImageGenerationProviderFactory } from '../../../domain/factories/images/ImageGenerationProviderFactory.js';
import type { GenerateImageParams } from '../../../domain/ports/ai/images/ImageGenerationProvider.js';
import { AIExecutionFailure } from '../../../domain/errors/AIExecutionFailure.js';
import { ImageEditingError } from '../../../domain/models/images/ImageEditing.js';
import type { ImageEditingAppService, ImageEditInputService, ImageEditScope } from './ImageEditingAppService.js';
import type { LayerizationOptions } from '../../../domain/ports/ai/images/ImageLayerizationProvider.js';
import type { ImageGenerationModelInfo } from '../../../domain/models/images/ImageGenerationModelInfo.js';
import CoreTypes from '../../../infrastructure/di/types.js';

@injectable()
export class ImageSourceGenerationService {
  constructor(
    @inject(CoreTypes.ImageGenerationProviderFactory) private readonly providers: ImageGenerationProviderFactory,
    @inject(CoreTypes.ImageEditInputService) private readonly inputs: ImageEditInputService,
    @inject(CoreTypes.ImageEditingAppService) private readonly editing: ImageEditingAppService,
  ) {}

  private activeLayers = 0;
  private readonly waiting = new Set<() => void>();

  private async acquireLayerSlot(limit: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.activeLayers < limit) {
      this.activeLayers++;
      return;
    }
    if (this.waiting.size >= limit * 2) {
      throw new ImageEditingError('image_edit_busy', 'Layer editing is busy. Try again shortly.', 429);
    }

    // Queue only identifiers. Read image bytes and recheck the owner after admission.
    await new Promise<void>((resolve, reject) => {
      const admit = () => {
        signal.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = () => {
        this.waiting.delete(admit);
        reject(signal.reason);
      };
      this.waiting.add(admit);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  private releaseLayerSlot() {
    const next = this.waiting.values().next().value;
    if (next) {
      this.waiting.delete(next);
      next();
    } else {
      this.activeLayers--;
    }
  }

  layerModels(): ImageGenerationModelInfo[] {
    if (!this.editing.getCapabilities().enabled) return [];
    const models: ImageGenerationModelInfo[] = this.providers.getModels();
    return models.filter(model => model.capabilities?.layerization);
  }

  async createLayerDocument(
    userId: string,
    sourceId: string,
    signal: AbortSignal,
    options?: LayerizationOptions,
  ): Promise<string> {
    const document = await this.prepareLayerDocument(userId, sourceId, signal, options);
    return document.svg;
  }

  async prepareLayerDocument(
    userId: string,
    sourceId: string,
    signal: AbortSignal,
    options?: LayerizationOptions,
    scope?: ImageEditScope,
    authorizeDispatch?: () => Promise<void>,
  ): Promise<{ svg: string; hasEditableText?: boolean }> {
    const { enabled, limits } = this.editing.getCapabilities();
    if (!enabled) throw invalid('Image editing is disabled.');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]);
    await this.acquireLayerSlot(limits.concurrency, deadline);
    try {
      deadline.throwIfAborted();
      const [media] = await this.inputs.authorize(userId, [sourceId], scope);
      if (media.metadata?.kind === 'image_edit_mask') throw invalid('Choose a saved source image.');
      const model = options?.model ?? media.generationModel;
      if (!model) throw invalid('Choose a layer model for this image.');
      const provider = this.layerProvider(model);
      const caps = provider?.getModels().find(entry => entry.id === model)?.capabilities;
      if (options) {
        if (!provider?.layerize || !caps?.layerization) throw invalid('Choose an available layer model.');
        if (caps.layerization !== 'design' && (options.prompt || options.editableText !== undefined)) {
          throw invalid('The selected layer model only extracts text.');
        }
        const [source] = await this.inputs.read([media], limits, deadline);
        await authorizeDispatch?.();
        deadline.throwIfAborted();
        return await provider.layerize(source, options, deadline);
      }

      if (!provider?.createLayerDocument || !caps?.supportsLayerEditor) {
        throw invalid('The source model is unavailable for layer editing.');
      }
      const [source] = await this.inputs.read([media], limits, deadline);
      return { svg: await provider.createLayerDocument(source, deadline) };
    } finally {
      this.releaseLayerSlot();
    }
  }

  private layerProvider(model: string) {
    try {
      return this.providers.getService(model);
    } catch {
      return undefined;
    }
  }

  async generate(userId: string, params: GenerateImageParams, scope?: ImageEditScope): Promise<string[]> {
    const { operation, model, sourceMediaId } = params;
    if (!model || !operation || !sourceMediaId || !/^[a-zA-Z0-9_-]{1,128}$/.test(sourceMediaId)) {
      throw invalid('Choose a model, an operation and a saved image.');
    }

    const provider = this.providers.getService(model);
    const caps = provider.getModels().find(entry => entry.id === model)?.capabilities;
    if (!provider.generateFromSource || !caps?.sourceOperations?.includes(operation)) {
      throw invalid('The selected model does not support this image operation.');
    }
    const unsupportedBackground = params.background !== undefined
      && !(operation === 'cutout' && params.background === 'transparent');
    if ((params.numberOfImages ?? 1) !== 1 || unsupportedBackground || params.quality || params.frameCount !== undefined ||
        params.frameDurationMs !== undefined || params.outputCompression !== undefined || (params.outputFormat && params.outputFormat !== 'png')) {
      throw invalid('Source operations produce PNG output and manage their own image count and output settings.');
    }

    const { limits, enabled } = this.editing.getCapabilities();
    if (!enabled) throw invalid('Enable image editing to process saved images.');
    const timeout = AbortSignal.timeout(limits.timeoutMs);
    const signal = params.abortSignal ? AbortSignal.any([timeout, params.abortSignal]) : timeout;
    signal.throwIfAborted();
    try {
      const [media] = await this.inputs.authorize(userId, [sourceMediaId], scope);
      if (media.metadata?.kind === 'image_edit_mask') throw invalid('Choose a saved source image.');
      const [source] = await this.inputs.read([media], limits, signal);
      return await provider.generateFromSource({ ...params, abortSignal: signal }, source);
    } catch (error) {
      if (error instanceof ImageEditingError) {
        throw new AIExecutionFailure({ code: 'provider_request_rejected', category: 'invalid_input',
          statusCode: error.statusCode, retryable: false, message: error.message });
      }
      throw error;
    }
  }
}

function invalid(message: string) {
  return new AIExecutionFailure({ code: 'provider_request_rejected', category: 'invalid_input',
    statusCode: 422, retryable: false, message });
}
