import { z } from 'zod';
import type { PreparedImageLayers } from '../../../../../application/services/media/PreparedImageLayers.js';
import { ImageEditingError } from '../../../../../domain/models/images/ImageEditing.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';

const request = z.object({
  sourceMediaId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  model: z.string().trim().min(1).max(160).optional(),
  prompt: z.string().trim().max(1000).optional(),
  editableText: z.boolean().optional(),
}).strict();

export function layerizeImageFunctions(layers?: PreparedImageLayers): ToolFunctionSpec[] {
  if (!layers) return [];
  const models = layers.models();
  const preferred = models.find(model => model.capabilities?.layerization === 'design') ?? models[0];
  if (!preferred) return [];

  return [{
    schema: {
      name: 'layerize_image',
      description: 'Separate one existing GAIA image into editable layers. Use an exact image reference from this conversation. Ask which image if ambiguous. Tell the user to choose Open layers on the result. If hasEditableText is false, explain that no editable text was extracted. Never claim specific objects or words were separated from the prompt alone. Never print IDs.',
      parameters: {
        type: 'object',
        properties: {
          sourceMediaId: { type: 'string', description: 'The GAIA image reference to separate.' },
          model: {
            type: 'string', enum: models.map(model => model.id),
            description: `Default ${preferred.id}. Available modes: ${models.map(m => m.id + ' (' + m.capabilities?.layerization + ')').join(', ')}.`,
          },
          prompt: { type: 'string', description: 'Design mode only. Optional instructions for which parts to separate or keep together, up to 1000 characters.' },
          editableText: { type: 'boolean', description: 'Design mode only. Extract editable lettering where possible (default true).' },
        },
        required: ['sourceMediaId'],
        additionalProperties: false,
      },
    },
    approval: {
      mode: 'always', approvalCategory: 'external_action', mandatoryWhen: () => true,
      summary: 'Send the selected image to the layer provider and prepare editable layers',
    },
    handler: async (args, userId, conversationId, context) => {
      if (!context?.runId || !context.invocation?.providerToolCallId || !context.conversation?.workingContext
        || !context.authorizeDispatch || context.imageEditSelection || context.userId !== userId || context.conversation.id !== conversationId) {
        throw new ImageEditingError('image_edit_context_required', 'Layer extraction requires a scoped GAIA Run.', 403);
      }

      const parsed = request.safeParse(args);
      if (!parsed.success) throw new ImageEditingError('image_edit_invalid_request', 'Choose one saved image and valid layer options.');
      const { sourceMediaId, model = preferred.id, ...options } = parsed.data;
      try {
        return await layers.prepare(userId, sourceMediaId, { model, ...options }, {
          runId: context.runId, conversationId: context.conversation.id,
          messageIds: context.conversation.workingContext.messageIds,
        }, context.invocation.providerToolCallId, context.authorizeDispatch, context.abortSignal);
      } catch (error) {
        if (error instanceof ImageEditingError && error.code === 'image_edit_busy') {
          throw new ToolExecutionFailure(error.code, false, 'not_executed', error.message);
        }
        throw error;
      }
    },
  }];
}
