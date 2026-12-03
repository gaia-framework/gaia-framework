import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { VideoGenerationRequestSchema } from '../../../requests/videos/VideoGenerationRequestSchema.js';
import { OMNI_VIDEO_MODEL } from '../../../../../../domain/models/videos/VideoGenerationRequest.js';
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
const videoHttpRequest = VideoGenerationRequestSchema.extend({
  prompt: describeTrimmedNonblankText(VideoGenerationRequestSchema.shape.prompt),
  references: z.array(videoReference.extend({
    mediaId: describeTrimmedNonblankText(videoReference.shape.mediaId),
  })).max(4).optional().meta({
    description: 'Distinct references after media ID trimming. At most one firstFrame and lastFrame; lastFrame requires firstFrame. Reference options require the Omni video model.',
    override: ({ jsonSchema }) => {
      jsonSchema.uniqueItems = true;
      const role = (value: string) => ({ type: 'object' as const, required: ['role'], properties: { role: { const: value } } });
      jsonSchema.allOf = [
        ...['firstFrame', 'lastFrame'].map(value => ({ contains: role(value), minContains: 0, maxContains: 1 })),
        { if: { contains: role('lastFrame') }, then: { contains: role('firstFrame') } },
      ];
    },
  }),
});

export const videosHttpContract: HttpApiContract = {
  router: 'VideosRouter',
  tags: [{ name: 'Videos', description: 'Synchronous video generation with persisted media results.' }],
  paths: {
    '/': {
      post: mediaOperation('generateVideo', 'Generate a video', {
        tags: ['Videos'],
        security: userWriteSecurity,
        requestBody: jsonBody(videoHttpRequest, { prompt: 'A sunrise over the sea.', model: OMNI_VIDEO_MODEL, aspectRatio: '16:9' }),
        description:
          'The HTTP response waits for the provider. Aspect ratio, resolution and reference options require the Gemini Omni video model, selected explicitly or as the configured default. Client disconnection cancels work. Provider failures may include uncertain=true when the remote outcome cannot be established.',
        responses: {
          200: jsonResponse(
            z.object({
              videos: z.array(z.string()),
              media: z.array(mediaDto),
            }),
          ),
          ...errorResponses([400, 401, 403, 404, 413, 415, 422, 429, 500, 503]),
          502: jsonResponse(httpError.extend({ uncertain: z.boolean().optional() }), 'Video provider failed'),
          504: jsonResponse(httpError.extend({ uncertain: z.boolean().optional() }), 'Video provider timed out'),
        },
      }),
    },
  },
};
