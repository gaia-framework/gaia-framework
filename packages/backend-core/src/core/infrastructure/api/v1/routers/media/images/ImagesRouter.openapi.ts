import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { ImageGenerationRequestSchema, layerDocumentRequest } from '../../../requests/images/ImageGenerationRequestSchema.js';
import { ImageEditMaskUploadSchema, ImageEditRequestSchema } from '../../../requests/images/ImageEditRequestSchema.js';
import { imageOutputCapabilitiesSchema } from '../../../requests/images/ImageOutputOptionsSchema.js';
import {
  errorResponses,
  headerParameter,
  httpError,
  jsonBody,
  jsonResponse,
  mediaOperation,
  mediaDto,
  userWriteSecurity,
} from '../shared/openapi/MediaHttpSchemas.js';

// The application policy also checks nonblank prompts and distinct, path-safe media IDs.
const imageEditHttpRequest = ImageEditRequestSchema.extend({
  prompt: ImageEditRequestSchema.shape.prompt.regex(/\S/),
  inputMediaIds: ImageEditRequestSchema.shape.inputMediaIds.meta({
    override: ({ jsonSchema }) => {
      jsonSchema.uniqueItems = true;
      jsonSchema.items = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,128}$' };
    },
  }),
});
export const imagesHttpContract: HttpApiContract = {
  router: 'ImagesRouter',
  tags: [{ name: 'Images', description: 'Generate and edit images with configured model capabilities.' }],
  paths: {
    '/': {
      post: mediaOperation('generateImages', 'Generate images from a prompt', {
        tags: ['Images'],
        security: userWriteSecurity,
        requestBody: jsonBody(ImageGenerationRequestSchema, {
          model: 'openai/gpt-image-2.6-flare',
          prompt: 'A quiet forest with gently moving leaves.',
          numberOfImages: 1,
          size: 'auto',
          outputFormat: 'gif',
          frameCount: 9,
          frameDurationMs: 200,
        }),
        responses: {
          200: jsonResponse(
            z.object({
              images: z.array(z.string()),
              media: z.array(mediaDto),
            }),
          ),
          ...errorResponses([400, 401, 403, 413, 422, 429, 500, 502, 503, 504]),
          402: jsonResponse(httpError, 'Insufficient provider credit'),
        },
      }),
    },
    '/layer-documents': {
      post: mediaOperation('createImageLayerDocument', 'Prepare editable layers for an owned Nano Banana 3 image', {
        tags: ['Images'], security: userWriteSecurity,
        requestBody: jsonBody(layerDocumentRequest, { sourceMediaId: 'media-image-1' }),
        responses: {
          200: jsonResponse(z.object({ svg: z.string() })),
          ...errorResponses([400, 401, 403, 404, 413, 415, 422, 429, 502, 503, 504]),
          402: jsonResponse(httpError, 'Insufficient provider credit'),
        },
      }),
    },
    '/edits/capabilities': {
      get: mediaOperation('getImageEditCapabilities', 'Get image editing capabilities', {
        tags: ['Images'],
        description: 'Mounted only when the image editing controller is registered.',
        responses: {
          200: jsonResponse(
            z.object({
              enabled: z.boolean(),
              defaultModel: z.string(),
              models: z.array(
                z.object({
                  id: z.string(),
                  provider: z.string(),
                  displayName: z.string(),
                  sizes: z.array(z.string()),
                  sizeBehavior: z.enum(['dimensions', 'aspect_ratio']),
                  inputFormats: z.array(z.string()),
                  maxInputImages: z.number(),
                  maxOutputImages: z.number(),
                  supportsMask: z.boolean().optional(),
                  capabilities: imageOutputCapabilitiesSchema.optional(),
                }),
              ),
              limits: z.object({
                maxInputImages: z.number(),
                maxOutputImages: z.number(),
                maxInputBytes: z.number(),
                maxTotalInputBytes: z.number(),
                maxInputPixels: z.number(),
                timeoutMs: z.number(),
                concurrency: z.number(),
              }),
            }),
          ),
          ...errorResponses([401, 403, 500]),
        },
      }),
    },
    '/edits/masks': {
      post: mediaOperation('uploadImageEditMask', 'Save a painted region for an owned source image', {
        tags: ['Images'], security: userWriteSecurity,
        description: 'Provide a single-frame opaque grayscale PNG with the displayed dimensions of the source. White selects pixels to change, black protects them, and intermediate gray softens the boundary. The stored selection is private to the user, unlisted in the Library, and bound to the source. The response ID can be reused for retries.',
        requestBody: jsonBody(ImageEditMaskUploadSchema),
        responses: { 200: jsonResponse(z.object({ mediaId: z.string() })), ...errorResponses([400, 401, 403, 404, 413, 422, 429, 502, 503, 504]) },
      }),
    },
    '/edits': {
      post: mediaOperation('editImages', 'Edit existing media images', {
        tags: ['Images'],
        security: userWriteSecurity,
        description:
          'Mounted only when the image editing controller is registered. Idempotency-Key must contain 1–200 letters, digits, underscores, periods, colons or hyphens. Identical retries reuse the operation; conflicting payloads fail, and removed replay outputs return 410. For a painted edit, supply maskMediaId from a selection uploaded for the first entry in inputMediaIds, and choose an editor advertising supportsMask with a static output format. Configured input/output limits and model-specific options are advertised by capabilities.',
        parameters: [headerParameter('Idempotency-Key', z.string().min(1).max(200).regex(/^[a-zA-Z0-9_.:-]+$/), 'Client-generated idempotency key.', true)],
        requestBody: jsonBody(imageEditHttpRequest, {
          inputMediaIds: ['media-image-1'],
          prompt: 'Make the sky blue.',
        }),
        responses: {
          200: jsonResponse(
            z.object({
              operationId: z.string(),
              model: z.string(),
              images: z.array(z.object({ type: z.literal('image'), mediaId: z.string() })),
            }),
          ),
          ...errorResponses([400, 401, 403, 404, 409, 410, 413, 415, 422, 429, 502, 503, 504]),
          402: jsonResponse(httpError, 'Insufficient provider credit'),
        },
      }),
    },
  },
};
