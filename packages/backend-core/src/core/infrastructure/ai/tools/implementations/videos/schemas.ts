import { defineFunctionToolSchemas } from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';

export const videoGenerationToolSchemas = defineFunctionToolSchemas({
  generate_video: {
    name: 'generate_video',
    description: 'Generate a video, or edit or extend a saved video with a supported model. For text-only models, send just prompt and model. Omit optional controls unless requested and supported by the selected model.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'Describe the shot. For meta/muse-video-2.0 use @Image1, @Video1 and @Audio1, numbered separately by type in reference order. Mention "the previous video" for the clip to continue, excluded from @Video numbering. For a first frame, name @Image1 in the prompt.',
        },
        model: {
          type: 'string',
          description:
            'Omit to use Google Omni when enabled, or specify a model returned by get_video_models for your configured provider.',
        },
        operation: {
          type: 'string',
          enum: ['generate', 'edit', 'extend'],
          description: 'Edit a saved clip with Wan, HappyWan, Muse Video 2 or FLUX 3.1 Video. Wan, HappyWan and Muse support extension. Muse continues the first video and returns only new footage, as does one-direction HappyWan.',
        },
        duration: { type: 'integer', description: 'Muse Video 2 supports 4–30 seconds (default 10). Wan: 2–30 seconds. HappyWan: 2–45. FLUX: 5–20 seconds. Use -1 for automatic Wan or FLUX duration. Vidu defaults to 5 seconds. Q3 accepts 1–16. Q4 accepts 5, 10 or 15 for text and 3–16 with image references or frames. For Ideogram or Sand AI MAGI-2 use the duration advertised by get_video_models.' },
        renderMode: { type: 'string', enum: ['fast', 'quality'], description: 'FLUX 3.1 Video only. Quality is the default.' },
        audio: { type: 'boolean', description: 'Include a generated soundtrack when optional. Omit for Muse Video 2 and FLUX, which always include audio.' },
        audioReferenceMode: {
          type: 'string',
          enum: ['reference', 'voice', 'soundtrack'],
          description: 'Muse Video 2 with audio clips only. Follow the prompt, match the voice in @Audio1, or copy @Audio1 as the soundtrack. Do not copy a soundtrack on extend. To preserve an edited clip’s own sound instead, omit this field and end the prompt with "Keep @Video1\'s original audio unchanged."',
        },
        aspectRatio: {
          type: 'string',
          enum: ['16:9', '9:16', 'adaptive', '21:9', '4:3', '1:1', '3:4', '2:1', '9:21'],
          description: 'Muse Video 2 supports 16:9, 9:16, 1:1, 21:9, 4:3 and 3:4. Omni, Vidu and MiniMax H3 accept 16:9 or 9:16. Omit for Vidu, Ideogram or H3 frame inputs. Wan and HappyWan also support adaptive, 21:9, 4:3, 1:1 and 3:4. Use adaptive for Wan frame inputs and HappyWan edits or extensions. FLUX also supports these ratios, plus 2:1 and 9:21.',
        },
        resolution: {
          type: 'string',
          enum: ['360p', '480p', '720p', '1080p', '1440p', '4k'],
          description: 'Omni accepts 360p, 720p, 1080p or 4k. Vidu and Muse Video 2 accept 720p. Wan and HappyWan accept 480p, 720p or 1080p. FLUX accepts 720p, 1080p, 1440p or 4k.',
        },
        references: {
          type: 'array',
          maxItems: 70,
          description:
            'Vidu accepts a first frame. Q4 Preview also accepts paired firstFrame and lastFrame, or up to four ordered images with role reference for guidance. Vidu, Omni, MiniMax H3, Ideogram, Wan, HappyWan and FLUX use a single attached image as the first frame when references are omitted. Sand AI MAGI-2 accepts up to ten saved image references and treats a single attached image as guidance. Use saved GAIA media IDs and roles for explicit references, or [] for text only on these models. Omit references for text-only providers. Wan supports 10 images, 5 videos and 5 audio clips. HappyWan supports 50, 10 and 10 respectively. For clip inputs use saved video or audio media IDs with role reference. HappyWan extension takes video only. Use reference for guidance or firstFrame/lastFrame for exact frames. Only HappyWan supports lastFrame alone. H3 accepts either frames or reference images in one request. FLUX accepts one firstFrame on its own or up to eight mixed image, audio and video references. In a FLUX edit, refer to Video 1 in the prompt. Each media type is numbered separately.',
          items: {
            type: 'object',
            properties: {
              mediaId: {
                type: 'string',
                description: 'Saved GAIA media ID. For Muse Video 2 use role reference and up to 20 images, 5 audio clips, 5 videos plus a previous clip for extend. Each video must be at least 4 seconds and all videos together at most 30 seconds. You may use attached:image:1, attached:audio:1 or attached:video:1 for complete files on the current message, numbered from 1 by type. Omit references to use all attached images only.',
              },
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
