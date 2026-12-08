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
        duration: {
          type: 'integer',
          minimum: 1,
          maximum: 16,
          description: 'Vidu only. Whole seconds, default 5. Q3 accepts 1–16. Q4 Preview accepts 5, 10 or 15 for text and accepts 3–16 with a first frame.',
        },
        aspectRatio: {
          type: 'string',
          enum: ['16:9', '9:16'],
          description: 'Omni, MiniMax H3 or Vidu. Default 16:9 for text prompts. Omit when supplying frames to H3 or Vidu.',
        },
        resolution: {
          type: 'string',
          enum: ['360p', '720p', '1080p', '4k'],
          description: 'Omni supports selectable resolutions. Vidu supports 720p.',
        },
        references: {
          type: 'array',
          maxItems: 4,
          description:
            'Vidu accepts one first frame only. Omni, MiniMax H3 and Vidu use one attached image as the first frame when references are omitted. Specify saved GAIA media IDs and roles for multiple images, or [] for text only. lastFrame requires firstFrame. H3 accepts either frames or reference images in one request.',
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
