import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { musicRequest } from '../../../../../../domain/models/media/MusicRequest.js';
import {
  errorResponses, jsonBody, jsonResponse, mediaOperation, mediaDto, userWriteSecurity, queryParameter,
} from '../shared/openapi/MediaHttpSchemas.js';

const musicModel = z.object({
  id: z.string(),
  displayName: z.string(),
  provider: z.string(),
  providerModel: z.string(),
  type: z.literal('music'),
  capabilities: z.object({
    formats: z.array(z.enum(['mp3', 'wav'])).min(1),
    audioReference: z.boolean(),
    editing: z.boolean(),
    minReferenceSeconds: z.number(),
    maxReferenceSeconds: z.number(),
    maxReferenceBytes: z.int().positive(),
    uploadPartBytes: z.int().positive(),
  }),
});

export const musicHttpContract: HttpApiContract = {
  router: 'MusicRouter',
  tags: [{ name: 'Music', description: 'Generate and edit saved music.' }],
  paths: {
    '/models': {
      get: mediaOperation('listMusicModels', 'List configured music models', {
        tags: ['Music'],
        description: 'The first configured music model is the default. Returns an empty list and an empty default identifier when music generation is disabled.',
        responses: {
          200: jsonResponse(z.object({ models: z.array(musicModel), defaultModel: z.string() })),
          ...errorResponses([401, 403, 429, 500]),
        },
      }),
    },
    '/': {
      post: mediaOperation('generateMusic', 'Generate music', {
        tags: ['Music'],
        security: userWriteSecurity,
        parameters: [queryParameter('delivery', z.literal('library'), 'Continue after disconnect and notify the owner.')],
        description: 'Wait for a saved audio track. Use a nonblank prompt and at most one owned referenceMediaId or editMediaId. Select a model from the music catalog. Library delivery continues while the process runs. Check the library before retrying an uncertain outcome.',
        requestBody: jsonBody(musicRequest, { prompt: 'A gentle instrumental jazz waltz.', format: 'mp3' }),
        responses: {
          200: jsonResponse(z.object({ media: z.array(mediaDto), completionNotified: z.boolean().optional() })),
          ...errorResponses([400, 401, 403, 404, 413, 415, 422, 429, 500, 502, 503]),
        },
      }),
    },
  },
};
