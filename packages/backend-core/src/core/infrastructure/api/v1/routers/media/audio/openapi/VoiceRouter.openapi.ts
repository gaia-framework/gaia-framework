import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonObject,
  jsonResponse,
  mediaOperation,
  timestamp,
  userWriteSecurity,
} from '../../shared/openapi/MediaHttpSchemas.js';

const ownedVoice = z.object({
  id: z.string(),
  userId: z.string(),
  provider: z.string(),
  externalVoiceId: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  metadata: jsonObject.nullable().optional(),
  createdAt: timestamp,
  updatedAt: timestamp.nullable().optional(),
});

const createdVoice = ownedVoice.extend({
  description: z.string().optional(),
  metadata: jsonObject.optional(),
  updatedAt: timestamp.optional(),
});

export const voiceHttpContract: HttpApiContract = {
  router: 'VoiceRouter',
  tags: [{ name: 'Voices', description: 'Provider voices and custom voice cloning.' }],
  paths: {
    '/': {
      get: mediaOperation('listSpeechVoices', 'List speech voices', {
        tags: ['Voices'],
        description:
          'Voice entries use the existing metatadata field for provider metadata. Provider IDs and descriptions are not included in this list response.',
        responses: {
          200: jsonResponse(
            z.object({
              platforms: z.array(
                z.object({
                  name: z.string(),
                  voices: z.array(
                    z.object({
                      name: z.string(),
                      gender: z.string(),
                      language: z.string(),
                      metatadata: jsonObject
                        .optional()
                        .describe('Legacy wire spelling of provider metadata.'),
                    }),
                  ),
                }),
              ),
            }),
          ),
          ...errorResponses([401, 403, 500]),
        },
      }),
    },
    '/cloning': {
      get: mediaOperation('getVoiceCloningCapabilities', 'Check voice cloning availability', {
        tags: ['Voices'],
        description:
          'Cloning defaults to disabled. When MiniMax cloning is available, providers lists all available cloning choices. The legacy available, provider and reason fields describe ElevenLabs. No credentials or account usage are returned.',
        responses: {
          200: jsonResponse(
            z.object({
              available: z.boolean(),
              provider: z.literal('elevenlabs'),
              providers: z.array(z.string()).optional(),
              reason: z.string().optional(),
            }),
          ),
          ...errorResponses([401, 403, 500]),
        },
      }),
    },
    '/mine': {
      get: mediaOperation('listOwnedSpeechVoices', 'List your personal voices', {
        tags: ['Voices'],
        description:
          'Only voices owned by the authenticated GAIA user. Available even when cloning is disabled. Provider labels never grant ownership.',
        responses: {
          200: jsonResponse(z.object({ voices: z.array(ownedVoice) })),
          ...errorResponses([401, 403, 500]),
        },
      }),
    },
    '/{id}': {
      delete: mediaOperation('deleteOwnedSpeechVoice', 'Delete your personal voice', {
        tags: ['Voices'],
        security: userWriteSecurity,
        description:
          'Deletes the owner-authorized voice at its provider and then removes its GAIA record. Missing and other-user IDs both return 404. Existing audio is unchanged; cloning need not be enabled.',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
            example: '4e78f06f-470d-4f6c-87ce-9560db637114',
          },
        ],
        responses: {
          204: { description: 'Voice deleted.' },
          ...errorResponses([401, 403, 404, 500, 503]),
        },
      }),
    },
    '/clone': {
      post: mediaOperation('cloneSpeechVoice', 'Clone a speech voice', {
        tags: ['Voices'],
        security: userWriteSecurity,
        description:
          'Requires voice cloning enabled in configuration. labels is a JSON-encoded object string. files contains one to three nonempty audio samples, at most 10 MiB each. Deployments can lower the file count, per-file byte limit, and combined sample budget. MiniMax accepts one sample of 10 seconds to 5 minutes. Clients must obtain speaker consent. Creation is never automatically retried. Names must be unique for this user. requiresVerification in returned metadata indicates provider verification is required.',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['description', 'files'],
                properties: {
                  description: { type: 'string', maxLength: 1000 },
                  name: { type: 'string', minLength: 1, maxLength: 100 },
                  labels: { type: 'string', maxLength: 4096, examples: ['{"accent":"american"}'] },
                  provider: { type: 'string', minLength: 1, maxLength: 100 },
                  files: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 3,
                    items: { type: 'string', format: 'binary' },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: jsonResponse(createdVoice),
          ...errorResponses([400, 401, 403, 409, 500, 503]),
          413: jsonResponse(z.object({
            error: z.string(),
            code: z.literal('voice_upload_too_large'),
            retryable: z.literal(false),
          }), 'Voice samples exceed the deployment upload limits.'),
        },
      }),
    },
  },
};
