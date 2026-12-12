import { uploadManifest } from '../../../../../../../application/services/media/ResumableMediaUploads.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import { MAX_LIBRARY_IMAGE_BYTES } from '../../../../../../../application/services/media/MediaAppService.js';
import {
  binaryContent,
  downloadHeaders,
  errorResponses,
  jsonResponse,
  mediaDto,
  mediaOperation,
  mediaOrigin,
  mediaType,
  pathParameters,
  queryParameter,
  userWriteSecurity,
} from '../../shared/openapi/MediaHttpSchemas.js';

const id = pathParameters('id');
export const mediaHttpContract: HttpApiContract = {
  router: 'MediaRouter',
  tags: [{ name: 'Media', description: 'Media metadata, Library membership, authenticated downloads and deletion.' }],
  paths: {
    '/': {
      get: mediaOperation('listMedia', 'List media', {
        parameters: [
          queryParameter('cursor', z.string()),
          queryParameter('limit', z.number(), 'Integer values are clamped to 1–200; default 50. Non-integers use 50.'),
          queryParameter('type', mediaType),
          queryParameter('origin', mediaOrigin),
          queryParameter('query', z.string()),
          queryParameter('sort', z.enum(['newest', 'oldest']).default('newest')),
        ],
        responses: {
          200: jsonResponse(z.object({ items: z.array(mediaDto), nextCursor: z.string().nullable() })),
          ...errorResponses(),
        },
      }),
    },
    '/uploads': {
      post: mediaOperation('beginMediaUpload', 'Start or resume a private media upload', {
        description: 'Hash each consecutive uploadPartBytes chunk with SHA-256. Submit the same manifest on retry to find missing zero-based parts.',
        security: userWriteSecurity,
        requestBody: { required: true, content: { 'application/json': { schema: uploadManifest } } },
        responses: {
          200: jsonResponse(z.object({ uploadId: z.string(), missingParts: z.array(z.int().nonnegative()) })),
          ...errorResponses([400, 401, 403, 413, 429, 500]),
        },
      }),
    },
    '/uploads/{uploadId}/parts/{index}': {
      put: mediaOperation('putMediaUploadPart', 'Store a verified part', {
        security: userWriteSecurity,
        parameters: pathParameters('uploadId', 'index'),
        requestBody: { required: true, content: binaryContent() },
        responses: { 204: { description: 'Part verified.' }, ...errorResponses([400, 401, 403, 404, 413, 500]) },
      }),
    },
    '/uploads/{uploadId}/complete': {
      post: mediaOperation('completeMediaUpload', 'Validate and save a recording to the Media Library', {
        security: userWriteSecurity,
        parameters: pathParameters('uploadId'),
        responses: {
          201: jsonResponse(mediaDto),
          ...errorResponses([400, 401, 403, 404, 409, 413, 415, 429, 500, 503]),
        },
      }),
    },
    '/videos': {
      post: mediaOperation('uploadMediaVideo', 'Upload a video to the Media Library', {
        description: 'Stores an owned MP4 for use as a video mediaId. Returns 413 above objectStorage.maxVideoUploadBytes, 415 for unsupported content.',
        security: userWriteSecurity,
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['video'],
                additionalProperties: false,
                properties: {
                  video: {
                    type: 'string', format: 'binary',
                    description: 'One MP4 file within the advertised maxVideoUploadBytes.',
                  },
                },
              },
              encoding: { video: { contentType: 'video/mp4, application/octet-stream' } },
            },
          },
        },
        responses: {
          201: jsonResponse(mediaDto, 'Video saved to the accountâ€™s Media Library.'),
          ...errorResponses([400, 401, 403, 413, 415, 429, 500, 503]),
        },
      }),
    },
    '/images': {
      post: mediaOperation('uploadMediaImage', 'Upload an image to the Media Library', {
        description: 'Stores an owned image for reuse by media workflows. Accepts PNG, JPEG, and WebP.',
        security: userWriteSecurity,
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['image'],
                additionalProperties: false,
                properties: {
                  image: {
                    type: 'string', format: 'binary',
                    description: `Image file, up to ${MAX_LIBRARY_IMAGE_BYTES} bytes.`,
                  },
                },
              },
              encoding: { image: { contentType: 'image/png, image/jpeg, image/webp, application/octet-stream' } },
            },
          },
        },
        responses: {
          201: jsonResponse(mediaDto, 'Image saved to the account’s Media Library.'),
          ...errorResponses([400, 401, 403, 413, 415, 429, 500, 503]),
        },
      }),
    },
    '/{id}': {
      get: mediaOperation('getMedia', 'Get media metadata', { parameters: id }),
      delete: mediaOperation('deleteMedia', 'Delete owned media', {
        parameters: id,
        security: userWriteSecurity,
        responses: {
          204: { description: 'Media deleted; no response body.' },
          ...errorResponses([401, 403, 404, 409, 500, 503]),
        },
      }),
    },
    '/{id}/library': {
      put: mediaOperation('addMediaToLibrary', 'Add media to Library', { parameters: id, security: userWriteSecurity }),
      delete: mediaOperation('removeMediaFromLibrary', 'Remove media from Library', {
        parameters: id,
        security: userWriteSecurity,
      }),
    },
    '/{id}/download': {
      get: mediaOperation('downloadMediaImage', 'Download original image', {
        parameters: id,
        description: 'Authenticated binary download; credentials are not forwarded to object storage.',
        responses: {
          200: {
            description: 'Original image bytes; Content-Type is the stored MIME type.',
            content: binaryContent('image/*'),
            headers: downloadHeaders,
          },
          ...errorResponses([401, 403, 404, 409, 415, 422, 429, 500, 503]),
        },
      }),
    },
    '/{id}/audio/download': {
      get: mediaOperation('downloadMediaAudio', 'Download original audio', {
        parameters: id,
        responses: {
          200: {
            description: 'Original audio bytes; Content-Type is the stored MIME type.',
            content: binaryContent('audio/*'),
            headers: downloadHeaders,
          },
          ...errorResponses([401, 403, 404, 409, 415, 422, 429, 500, 503]),
        },
      }),
    },
  },
};
