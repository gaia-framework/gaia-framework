import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { VideoGenerationRequestSchema } from '../../../requests/videos/VideoGenerationRequestSchema.js';
import {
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
} from '../shared/openapi/MediaHttpSchemas.js';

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
  prompt: describeTrimmedNonblankText(VideoGenerationRequestSchema.shape.prompt),
  references: z
    .array(
      videoReference.extend({
        mediaId: describeTrimmedNonblankText(videoReference.shape.mediaId),
      }),
    )
    .max(4)
    .optional()
    .meta({
      description:
        'Distinct references after media ID trimming. At most one firstFrame and lastFrame. A lastFrame requires a firstFrame. Gemini Omni, MiniMax H3 and Vidu support saved references. H3 accepts either frames or reference images per request.',
      override: ({ jsonSchema }) => {
        jsonSchema.uniqueItems = true;
        jsonSchema.allOf = [
          ...['firstFrame', 'lastFrame'].map(value => ({
            contains: role(value),
            minContains: 0,
            maxContains: 1,
          })),
          { if: { contains: role('lastFrame') }, then: { contains: role('firstFrame') } },
        ];
      },
    }),
}).meta({
  override: ({ jsonSchema }) => {
    jsonSchema.allOf = [
      {
        if: { required: ['duration'], properties: { duration: { type: 'integer' } } },
        then: { properties: { model: { enum: [...viduVideoModels] } } },
      },
      ...viduVideoModels.map(model => ({
        if: { required: ['model'], properties: { model: { const: model } } },
        then: {
          properties: {
            resolution: { const: '720p' },
            references: { maxItems: 1, items: role('firstFrame') },
          },
          if: { required: ['references'], properties: { references: { minItems: 1 } } },
          then: { properties: { aspectRatio: false, duration: durationBounds(model, 'imageToVideo') } },
          else: { properties: { duration: durationBounds(model, 'textToVideo') } },
        },
      })),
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
        requestBody: jsonBody(videoHttpRequest, {
          prompt: 'A sunrise over the sea.',
          model: OMNI_VIDEO_MODEL,
          aspectRatio: '16:9',
        }),
        description:
          'The HTTP response waits for the provider. Gemini Omni accepts aspect ratio, resolution and saved references. MiniMax H3 accepts aspect ratio and saved references at a fixed 768p resolution. The selected or default video model must support any requested controls. Vidu accepts a whole-number duration in seconds, defaults to 5 seconds at 720p, and accepts one optional saved first frame. Omit aspect ratio when using H3 or Vidu frame inputs. Client disconnection stops local work. A submitted provider job may continue, with uncertain=true when its outcome cannot be established.',
        responses: {
          200: jsonResponse(
            z.object({
              videos: z.array(z.string()),
              media: z.array(mediaDto),
            }),
          ),
          ...errorResponses([400, 401, 403, 404, 413, 415, 422, 429, 500, 503]),
          402: jsonResponse(
            httpError.extend({ uncertain: z.boolean().optional() }),
            'Insufficient provider credit',
          ),
          502: jsonResponse(
            httpError.extend({ uncertain: z.boolean().optional() }),
            'Video provider failed',
          ),
          504: jsonResponse(
            httpError.extend({ uncertain: z.boolean().optional() }),
            'Video provider timed out',
          ),
        },
      }),
    },
  },
};
