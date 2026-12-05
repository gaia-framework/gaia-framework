import { defineFunctionToolSchemas } from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';

export const videoGenerationToolSchemas = defineFunctionToolSchemas({
  generate_video: {
    name: 'generate_video',
    description: 'Generate an AI generated video from a prompt',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'The prompt to generate the video from. Should be a detailed description of the desired video content.',
        },
        model: {
          type: 'string',
          description:
            'Omit to use Google Omni when enabled, or specify a model returned by get_video_models for your configured provider.',
        },
        aspectRatio: {
          type: 'string',
          enum: ['16:9', '9:16'],
          description: 'Omni or MiniMax H3. Default 16:9 for text prompts. Omit for H3 first or last frame input.',
        },
        resolution: {
          type: 'string',
          enum: ['360p', '720p', '1080p', '4k'],
          description: 'Omni only. Default 720p.',
        },
        references: {
          type: 'array',
          maxItems: 4,
          description:
            'Omni and MiniMax H3 use one attached image as the first frame when references are omitted. Specify saved GAIA media IDs and roles for multiple images, or [] for text only. lastFrame requires firstFrame. H3 accepts either frames or reference images in one request.',
          items: {
            type: 'object',
            properties: {
              mediaId: { type: 'string' },
              role: { type: 'string', enum: ['reference', 'firstFrame', 'lastFrame'] },
            },
            required: ['mediaId', 'role'],
            additionalProperties: false,
          },
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  get_video_models: {
    name: 'get_video_models',
    description: 'Get a list of available video generation models',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
});
