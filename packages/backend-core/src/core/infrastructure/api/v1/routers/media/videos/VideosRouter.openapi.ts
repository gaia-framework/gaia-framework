import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { VideoGenerationRequestSchema } from '../../../requests/videos/VideoGenerationRequestSchema.js';
import {
  FLUX_VIDEO_MODEL,
  FLUX_VIDEO_DURATION,
  FLUX_VIDEO_MAX_REFERENCES,
  fluxVideoRatios,
  fluxVideoResolutions,
  miniMaxH3VideoModels,
  OMNI_VIDEO_MODEL,
  viduVideoModels,
  viduDurationRange,
} from '../../../../../../domain/models/videos/VideoGenerationRequest.js';
import { describeTrimmedNonblankText } from '../../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import {
  errorResponses,
  httpError,
  jsonBody,
  jsonResponse,
  mediaOperation,
  mediaDto,
  userWriteSecurity,
  queryParameter,
} from '../shared/openapi/MediaHttpSchemas.js';

import {
  SAND_MAGI_VIDEO_ASPECT_RATIOS,
  SAND_MAGI_VIDEO_DURATION,
  SAND_MAGI_VIDEO_MAX_REFERENCES,
  SAND_MAGI_VIDEO_MODEL,
  SAND_MAGI_VIDEO_RESOLUTION,
} from '../../../../../../domain/models/videos/SandVideoModel.js';
import { ideogramVideoModels } from '../../../../../../domain/models/videos/IdeogramVideoModels.js';
import { wanVideoModels } from '../../../../../../domain/models/videos/WanVideoModels.js';
import {
  META_VIDEO_ASPECT_RATIOS,
  META_VIDEO_DURATION,
  META_VIDEO_MAX_REFERENCES,
  META_VIDEO_MODEL,
  META_VIDEO_RESOLUTION,
} from '../../../../../../domain/models/videos/MetaVideoModels.js';

const videoReference = VideoGenerationRequestSchema.shape.references.unwrap().element;
const role = (value: string) => ({
  type: 'object' as const,
  required: ['role'],
  properties: { role: { const: value } },
});

function durationBounds(model: string, mode: 'textToVideo' | 'imageToVideo') {
  const { min, max, allowedValues } = viduDurationRange(model, mode);
  return allowedValues ? { enum: allowedValues } : { minimum: min, maximum: max };
}

const videoHttpRequest = VideoGenerationRequestSchema.extend({
  audioReferenceMode: VideoGenerationRequestSchema.shape.audioReferenceMode.describe(
    'Muse Video 2 only. Use audio as guidance or match the first voice or copy the first soundtrack. Copying is unavailable when continuing a clip.',
  ),
  prompt: describeTrimmedNonblankText(VideoGenerationRequestSchema.shape.prompt),
  references: z
    .array(
      videoReference.extend({
        mediaId: describeTrimmedNonblankText(videoReference.shape.mediaId),
      }),
    )
    .max(70)
    .optional()
    .meta({
      description:
        'Each role and media ID pair must be distinct after trimming. Equivalent UUID spellings identify the same media. At most one firstFrame and lastFrame. Vidu accepts a first frame. Q4 also supports paired start/end frames or up to four image references. HappyWan accepts a last frame alone. Muse Video 2 accepts reference roles only. Use up to 20 images, 5 audio clips and 5 videos plus a previous clip on extension. Each video must be at least 4 seconds and total video must fit 30 seconds. Gemini Omni and MiniMax H3 accept up to four images. Wan and HappyWan accept ordered image, video and audio references, or frame images. H3 accepts either frames or reference images per request. FLUX accepts a single start frame or up to eight image, video or audio references.',
      override: ({ jsonSchema }) => {
        jsonSchema.uniqueItems = true;
        jsonSchema.allOf = [
          ...['firstFrame', 'lastFrame'].map((value) => ({
            contains: role(value),
            minContains: 0,
            maxContains: 1,
          })),
        ];
      },
    }),
}).meta({
  override: ({ jsonSchema }) => {
    jsonSchema.allOf = [
      {
        if: { required: ['model'], properties: { model: { const: META_VIDEO_MODEL } } },
        then: {
          properties: {
            audio: false,
            duration: { minimum: META_VIDEO_DURATION.min, maximum: META_VIDEO_DURATION.max },
            aspectRatio: { enum: [...META_VIDEO_ASPECT_RATIOS] },
            resolution: { const: META_VIDEO_RESOLUTION },
            references: {
              description: 'Ordered by kind. Up to 20 images, five audio clips and five video clips. For extend, the first video is a separate previous clip.',
              maxItems: META_VIDEO_MAX_REFERENCES,
              items: role('reference'),
            },
          },
          allOf: [
            {
              if: { required: ['operation'], properties: { operation: { const: 'extend' } } },
              then: { properties: { audioReferenceMode: { enum: ['reference', 'voice'] } } },
              else: { properties: { references: { maxItems: META_VIDEO_MAX_REFERENCES - 1 } } },
            },
            {
              if: { anyOf: [
                { required: ['operation'], properties: { operation: { enum: ['edit', 'extend'] } } },
                { required: ['audioReferenceMode'], properties: { audioReferenceMode: {} } },
              ] },
              then: { required: ['references'], properties: { references: { minItems: 1 } } },
            },
          ],
        },
        else: { additionalProperties: true, properties: { audioReferenceMode: false } },
      },
      {
        if: { required: ['model'], properties: { model: { const: FLUX_VIDEO_MODEL } } },
        then: {
          properties: {
            operation: { enum: ['generate', 'edit'] },
            audio: false,
            aspectRatio: { enum: [...fluxVideoRatios] },
            resolution: { enum: Object.keys(fluxVideoResolutions) },
            duration: { anyOf: [{ const: -1 }, { minimum: FLUX_VIDEO_DURATION.min, maximum: FLUX_VIDEO_DURATION.max }] },
            references: { oneOf: [
              { minItems: 1, maxItems: 1, items: role('firstFrame') },
              { maxItems: FLUX_VIDEO_MAX_REFERENCES, items: role('reference') },
            ] },
          },
          if: { required: ['operation'], properties: { operation: { const: 'edit' } } },
          then: { additionalProperties: true, required: ['references'], properties: { references: { minItems: 1, items: role('reference') } } },
        },
        else: { additionalProperties: true, properties: { renderMode: false } },
      },
      {
        if: { required: ['model'], properties: { model: { enum: [FLUX_VIDEO_MODEL, META_VIDEO_MODEL, SAND_MAGI_VIDEO_MODEL, ...wanVideoModels.keys(), ...ideogramVideoModels.keys()] } } },
        else: {
          additionalProperties: true,
          properties: {
            references: { maxItems: 4 },
            operation: false,
            audio: false,
            resolution: { enum: ['360p', '720p', '1080p', '4k'] },
            aspectRatio: { enum: ['16:9', '9:16'] },
          },
        },
      },
      {
        if: {
          required: ['model'],
          properties: { model: { enum: ['alibaba/happywan', 'alibaba/happywan-prime'] } },
        },
        else: {
          additionalProperties: true,
          properties: {
            references: {
              if: { contains: role('lastFrame') },
              then: { contains: role('firstFrame') },
            },
          },
        },
      },
      ...viduVideoModels.map(model => ({
        if: { required: ['model'], properties: { model: { const: model } } },
        then: {
          properties: {
            resolution: { const: '720p' },
            references: model === 'vidu/viduq4-preview'
              ? { oneOf: [
                { minItems: 1, maxItems: 2, items: { anyOf: [role('firstFrame'), role('lastFrame')] } },
                { maxItems: 4, items: role('reference') },
              ] }
              : { maxItems: 1, items: role('firstFrame') },
          },
          if: { required: ['references'], properties: { references: { minItems: 1 } } },
          then: {
            properties: { duration: durationBounds(model, 'imageToVideo') },
            if: { properties: { references: { contains: role('firstFrame') } } },
            then: { properties: { aspectRatio: false } },
          },
          else: { properties: { duration: durationBounds(model, 'textToVideo') } },
        },
      })),
      {
        if: { required: ['model'], properties: { model: { const: SAND_MAGI_VIDEO_MODEL } } },
        then: {
          properties: {
            operation: { const: 'generate' },
            duration: { minimum: SAND_MAGI_VIDEO_DURATION.min, maximum: SAND_MAGI_VIDEO_DURATION.max },
            aspectRatio: { enum: [...SAND_MAGI_VIDEO_ASPECT_RATIOS] },
            resolution: { const: SAND_MAGI_VIDEO_RESOLUTION },
            references: { maxItems: SAND_MAGI_VIDEO_MAX_REFERENCES, items: role('reference') },
          },
        },
      },
      ...Array.from(ideogramVideoModels, ([model, profile]) => ({
        if: { required: ['model'], properties: { model: { const: model } } },
        then: {
          properties: {
            operation: { const: 'generate' },
            audio: profile.audio ? { type: 'boolean' as const } : false,
            duration: { minimum: profile.duration.min, maximum: profile.duration.max },
            aspectRatio: { enum: profile.ratios },
            resolution: profile.resolutions.length ? { enum: profile.resolutions } : false,
            references: profile.references
              ? { oneOf: [
                { maxItems: 4, items: role('reference') },
                { minItems: 1, maxItems: 2, items: { anyOf: [role('firstFrame'), role('lastFrame')] } },
              ] }
              : { maxItems: 2, items: { anyOf: [role('firstFrame'), role('lastFrame')] } },
          },
          if: { required: ['references'], properties: { references: { contains: role('firstFrame') } } },
          then: { properties: { aspectRatio: false } },
        },
      })),
      {
        if: { required: ['duration', 'model'], properties: { duration: {}, model: {} } },
        then: { properties: { model: { enum: [FLUX_VIDEO_MODEL, META_VIDEO_MODEL, SAND_MAGI_VIDEO_MODEL, ...viduVideoModels, ...wanVideoModels.keys(), ...ideogramVideoModels.keys()] } } },
      },
      {
        if: { required: ['model'], properties: { model: { enum: [...wanVideoModels.keys()] } } },
        then: { properties: { duration: { not: { const: 1 } } } },
      },
      {
        if: { required: ['model'], properties: { model: { enum: [...miniMaxH3VideoModels] } } },
        then: {
          properties: { resolution: false },
          if: {
            required: ['references'],
            properties: { references: { contains: role('firstFrame') } },
          },
          then: {
            properties: {
              aspectRatio: false,
              references: { not: { contains: role('reference') } },
            },
          },
        },
      },
    ];
  },
});

export const videosHttpContract: HttpApiContract = {
  router: 'VideosRouter',
  tags: [
    { name: 'Videos', description: 'Synchronous video generation with persisted media results.' },
  ],
  paths: {
    '/': {
      post: mediaOperation('generateVideo', 'Generate a video', {
        tags: ['Videos'],
        security: userWriteSecurity,
        parameters: [queryParameter('delivery', z.literal('library'), 'Continue saving the video after the client disconnects and notify the signed-in user of the outcome.')],
        requestBody: jsonBody(videoHttpRequest, {
          prompt: 'A sunrise over the sea.',
          model: OMNI_VIDEO_MODEL,
          aspectRatio: '16:9',
        }),
        description:
          'The HTTP response waits for the provider. Gemini Omni accepts aspect ratio, resolution and saved references. MiniMax H3 accepts aspect ratio and saved references at a fixed 768p resolution. Vidu defaults to five seconds at 720p. Sand AI MAGI-2 supports text, saved reference images and optional soundtrack at 1080p. Ideogram offers text generation, frame pairs and model-specific reference images, duration, resolution and audio settings. Omit aspect ratio for Ideogram, H3 and Vidu frame inputs. Wan and Muse Video 2 support saved image, audio and video references, editing and extension. Muse always generates sound, supports matching voices, and can copy a soundtrack when generating or editing. Only HappyWan supports a standalone end frame. FLUX 3.1 Video supports Fast or Quality rendering, text and mixed references, a single opening frame, or editing a saved clip. It always includes audio. By default, client disconnection stops local work. With delivery=library, the server continues while its process is running and sends an inbox notification. If the response includes completionNotified=true, the client should not send a duplicate notification. A submitted provider job may continue, with uncertain=true when its outcome cannot be established.',
        responses: {
          200: jsonResponse(
            z.object({
              completionNotified: z.boolean().optional(),
              videos: z.array(z.string()),
              media: z.array(mediaDto),
            }),
          ),
          ...errorResponses([400, 401, 403, 404, 413, 415, 422, 429, 500, 503]),
          402: jsonResponse(
            httpError,
            'Insufficient provider credit',
          ),
          502: jsonResponse(
            httpError,
            'Video provider failed',
          ),
          504: jsonResponse(
            httpError,
            'Video provider timed out',
          ),
        },
      }),
    },
  },
};
