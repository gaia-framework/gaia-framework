import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../di/types.js';
import { PreparedImageLayers } from '../../../../../application/services/media/PreparedImageLayers.js';
import { layerizeImageFunctions } from './LayerizeImageFunction.js';
import { BaseTool } from '../../base/BaseTool.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';
import type { ImageEditingAppService } from '../../../../../application/services/media/ImageEditingAppService.js';
import { ConfigService } from '@gaia-framework/config';
import { ImageEditingError } from '../../../../../domain/models/images/ImageEditing.js';
import { imageOutputToolProperties, museImageSizeGuide } from './ImageOutputToolProperties.js';
import { bindImageEditSelection } from '../../../../../domain/services/media/ImageEditPolicy.js';

@injectable()
export class ImageEditingTool extends BaseTool {
  readonly id = 'imageEditing';
  readonly description = 'Edit selected saved images with an explicitly supported image editor';
  constructor(@inject(CoreTypes.ImageEditingAppService) private readonly editing: ImageEditingAppService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(PreparedImageLayers) private readonly layers?: PreparedImageLayers) { super(); }

  getEnabledOverride() {
    return this.config.getOptionalBoolean('tools.capabilities.imageEditing.enabled') === true
      && this.editing.getCapabilities().enabled && this.editing.getCapabilities().models.length > 0;
  }

  getFunctions(): ToolFunctionSpec[] {
    const { models, defaultModel } = this.editing.getCapabilities();
    const maxInputs = Math.max(1, ...models.map(model => model.maxInputImages));
    const maxOutputs = Math.max(1, ...models.map(model => model.maxOutputImages));
    const referenceGuides = models.flatMap(model => {
      const prefix = model.capabilities?.referenceTagPrefix;
      return prefix
        ? [`${model.id} allows up to ${model.maxInputImages} inputs and ${model.maxOutputImages} outputs. Name references ${prefix}1, ${prefix}2 and so on, in inputMediaIds order.`]
        : [];
    });

    return [{ schema: { name: 'edit_image', description: 'Edit existing GAIA images. Use exact GAIA image references from the conversation or attached selection. Preserve originals. Ask which image if ambiguous. Select only a listed editing model; never substitute a chat model. GAIA displays the resulting images automatically; do not print media IDs or GAIA image-reference labels in your reply.',
      parameters: { type: 'object', properties: {
        ...imageOutputToolProperties,
        inputMediaIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: maxInputs, description: 'Ordered GAIA media IDs of the reference images.' },
        prompt: { type: 'string', description: ['Requested changes and what must remain unchanged.', ...referenceGuides].join(' ') },
        model: { type: 'string', enum: models.map(model => model.id), description: `Image editing model. Default: ${defaultModel}.` },
        numberOfImages: { type: 'integer', minimum: 1, maximum: maxOutputs, description: 'Defaults to one. Respect the selected editor’s limit.' },
        size: {
          type: 'string',
          description: [
            'auto, 1024x1024, 1536x1024, or 1024x1536.',
            'MiniMax H3 Image accepts 655360 to 20000000 pixels and aspect ratios up to 3:1.',
            'FLUX 3.1 defaults to the first image’s dimensions and accepts exact sizes from 250000 to 16822272 pixels with aspect ratios up to 8:1.',
            'OpenAI GPT Image 2/2.5/2.6 static output supports custom multiples of 16, edges <=3840, aspect ratio <=3:1, and 655360 to 8294400 pixels.',
            'GIF uses auto or a listed preset. Qwen Image 3.0 supports 262144 to 4194304 pixels at up to 8:1.',
            museImageSizeGuide,
          ].join(' '),
        },
      }, required: ['inputMediaIds', 'prompt'], additionalProperties: false } },
    approval: { mode: 'always', approvalCategory: 'external_action', summary: 'Send the selected images to the image editor and save new edited images',
      mandatoryWhen: args => typeof args === 'object' && args !== null && 'maskMediaId' in args },
    handler: (args, userId, conversationId, context) => {
      if (!context?.runId || !context.invocation || !context.conversation?.workingContext
        || context.userId !== userId || context.conversation.id !== conversationId) {
        throw new ImageEditingError('image_edit_context_required', 'Image editing requires a scoped GAIA Run.', 403);
      }
      const selection = context.imageEditSelection;
      if (selection && (!context.authorizeDispatch || args?.maskMediaId !== selection.maskMediaId
        || args?.maskSourceMediaId !== selection.maskSourceMediaId || args?.model !== selection.model)) {
        throw new ImageEditingError('image_edit_approval_required', 'Approve the selected image, painted region and editor before sending.', 403);
      }
      return this.editing.edit(userId, bindImageEditSelection(args, selection), {
        ...(selection ? { authorizeDispatch: context.authorizeDispatch } : {}),
        idempotencyKey: `${context.runId}:${context.invocation.providerToolCallId}`,
        abortSignal: context.abortSignal,
        scope: { runId: context.runId, conversationId: context.conversation.id,
          messageIds: context.conversation.workingContext.messageIds },
      });
    } }, ...layerizeImageFunctions(this.layers)];
  }
}
