import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  queryParameter,
  readSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import { LLMSettingsSchema } from '../../requests/chat/LLMSettingsSchema.js';
import { imageOutputCapabilitiesSchema } from '../../requests/images/ImageOutputOptionsSchema.js';
import { legacyInputModalities, modelCatalogMediaType } from './catalogRepresentation.js';

const durationRange = z.object({
  min: z.int(),
  max: z.int(),
  default: z.int(),
  allowedValues: z.array(z.int()).optional().describe('When present, only the listed durations are accepted.'),
});
const baseModel = { id: z.string(), providerModel: z.string(), displayName: z.string(), provider: z.string() };
const modelInfoSchema = (expanded: boolean) => z
  .discriminatedUnion('type', [
    z.object({
      ...baseModel,
      type: z.literal('llm'),
      supportsTools: z.boolean().optional(),
      supportsConversationalImageEditing: z.boolean().optional(),
      supportsInstructions: z.boolean().optional(),
      supportsReasoning: z.boolean().optional(),
      supportedReasoningEfforts: z
        .array(z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']))
        .optional(),
      maxContextLength: z.number().optional(),
      maxOutputTokens: z.number().optional(),
      ...(expanded && {
        supportedHostedTools: z.array(z.string()).optional().describe('Selectable provider-hosted tools, independent of GAIA function calling.'),
        supportsFastMode: z.boolean().optional(),
        videoUnderstanding: z.object({
          allowedExecutionModes: z.array(z.enum(['client', 'server'])).min(1),
          defaultExecutionMode: z.enum(['client', 'server']),
          reviewModes: z.array(z.enum(['auto', 'full', 'range'])),
          maxHostedVideoBytes: z.int().positive().optional(),
          hostedFileExpirySeconds: z.int().min(3600).max(2592000).optional(),
          hostedToolStrategy: z.literal('separate_review').optional().describe(
            'When hosted video and GAIA functions are both enabled, a separate video review request may add latency and cost.',
          ),
        }).optional().describe('Processing choices allowed by this deployment for the selected model.'),
        inputLimits: z.object({
          maxAttachments: z.int().positive().optional().describe('Total new attachments, including saved media references.'),
          maxImages: z.int().positive().optional(),
          uploadPartBytes: z.int().positive().optional(),
          maxAudioUploadBytes: z.int().positive().optional(),
          maxAudioRecordingSeconds: z.int().positive().optional(),
          audioSegmentSeconds: z.int().positive().optional(),
          maxVideoUploadBytes: z.int().positive().optional().describe('Per authenticated multipart MP4 upload.'),
          maxVideos: z.int().positive().optional(),
          maxAudioFiles: z.int().positive().optional(),
          maxInlineBytes: z.int().positive().optional().describe('Combined inline data URLs on the new turn, including prefixes and base64 padding.'),
          maxAudioDurationSeconds: z.int().positive().optional().describe('Per recording.'),
          maxDecodedAudioBytes: z.int().positive().optional().describe('Provider request budget including earlier audio and video read results.'),
        }).optional().describe('Apply all advertised constraints together. Omitted limits are unknown.'),
        supportsAgenticVideo: z.boolean().optional().describe('Supports model-directed inspection of the video timeline.'),
      }),
      inputModalities: z.array(expanded
        ? z.string().describe('Input modality name. Ignore unrecognized values.')
        : z.enum(legacyInputModalities)).optional(),
      outputModalities: z.array(z.enum(['text', 'image', 'audio'])).optional(),
      defaultSettings: LLMSettingsSchema.optional(),
      disabled: z.boolean().optional(),
      deprecated: z.boolean().optional(),
    }),
    z.object({
      ...baseModel,
      type: z.literal('embedding'),
      defaultDimension: z.number().optional(),
      supportedDimensions: z.array(z.number()).optional(),
      modalities: z.array(z.enum(['text', 'image', 'multimodal'])).optional(),
      supportedPurposes: z.array(z.enum(['document', 'query'])).optional(),
      dimension: z.number().optional(),
    }),
    z.object({
      ...baseModel,
      type: z.literal('image'),
      capabilities: imageOutputCapabilitiesSchema
        .extend({
          supportsLayerEditor: z.boolean().optional(),
          layerization: z.enum(['design', 'text']).optional(),
          upscaleSizes: z.array(z.string()).optional(),
          sourceOperations: z.array(z.enum(['upscale', 'layers', 'cutout'])).optional(),
          sizes: z.array(z.string()).optional(),
          maxOutputImages: z.number().optional(),
        })
        .optional(),
    }),
    z.object({
      ...baseModel,
      type: z.literal('video'),
      capabilities: z
        .object({
          textToVideo: z.boolean(),
          imageToVideo: z.boolean(),
          referenceImages: z.boolean(),
          firstLastFrames: z.boolean(),
          aspectRatios: z.array(z.string()),
          resolutions: z.array(z.string()),
          maxReferences: z.number(),
          videoEditing: z.boolean(),
          videoExtension: z.boolean(),
          durationControl: z.boolean(),
          durationSeconds: z.object({ textToVideo: durationRange, imageToVideo: durationRange }).optional(),
          maxDuration: z.number().optional(),
          outputAudio: z.boolean().optional(),
          startFrameOnly: z.boolean().optional(),
          automaticDuration: z.boolean().optional(),
          renderModes: z.array(z.enum(['fast', 'quality'])).optional(),
          editPreservesDuration: z.boolean().optional(),
          extensionVideoOnly: z.boolean().optional(),
          extensionUsesFirstVideo: z.boolean().optional(),
          audioAlwaysOn: z.boolean().optional(),
          audioReferenceModes: z.array(z.enum(['reference', 'voice', 'soundtrack'])).optional(),
          referenceTagStyle: z.literal('indexed').optional(),
          uploadPartBytes: z.int().positive().optional(),
          maxAudioUploadBytes: z.int().positive().optional(),
          maxVideoUploadBytes: z.int().positive().optional(),
          referenceLimits: z.object({
            minVideoSeconds: z.number().positive().optional(),
            maxAudioBytes: z.int().positive().optional(),
            audioMimeTypes: z.array(z.string()).optional(),
            maxTotalBytes: z.int().positive().optional(),
            maxImages: z.number(), maxVideos: z.number(), maxAudio: z.number(), maxClipSeconds: z.number(),
            standaloneLastFrame: z.boolean(), clipLimitPerReference: z.boolean().optional(),
          }).optional(),
        })
        .optional(),
    }),
    z.object({ ...baseModel, type: z.literal('speech_to_text') }),
    z.object({ ...baseModel, type: z.literal('text_to_speech'), supportsInstructions: z.boolean().optional() }),
  ]);
export const ModelInfoSchema = modelInfoSchema(false).meta({ id: 'CoreModelInfo' });
export const ModelsResponseSchema = z.object({ models: z.array(ModelInfoSchema), defaultModel: z.string() });
const expandedCatalogSchema = ModelsResponseSchema.extend({
  models: z.array(modelInfoSchema(true)),
});

export const modelsContract: HttpApiContract = {
  router: 'ModelsRouter',
  tags: [{ name: 'Models', description: 'Configured provider models and capability metadata.' }],
  components: { schemas: { CoreModelInfo: ModelInfoSchema } },
  paths: {
    '/': {
      get: {
        operationId: 'listModels',
        summary: 'List configured models',
        description: 'Request application/vnd.gaia.model-catalog+json for extensible input modalities and per-model hosted tools. The default application/json representation retains the original v1 model fields.',
        tags: ['Models'],
        security: readSecurity,
        parameters: [
          queryParameter('type', z.enum(['llm', 'embedding', 'image', 'video', 'speech_to_text', 'text_to_speech'])),
        ],
        responses: {
          200: {
            description: 'Models and default model identifier',
            headers: {
              Vary: { schema: { type: 'string' }, description: 'Catalog responses vary by the Accept header.', example: 'Accept' },
            },
            content: {
              'application/json': {
                schema: ModelsResponseSchema,
                example: {
                  models: [{
                    id: 'configured-model',
                    providerModel: 'provider-model',
                    displayName: 'Configured model',
                    provider: 'openai',
                    type: 'llm',
                    supportsTools: true,
                  }],
                  defaultModel: 'configured-model',
                },
              },
              [modelCatalogMediaType]: {
                schema: expandedCatalogSchema,
                example: {
                  models: [{
                    id: 'google/gemini-3.8-flash',
                    providerModel: 'gemini-3.8-flash',
                    displayName: 'Gemini 3.8 Flash',
                    provider: 'google',
                    type: 'llm',
                    inputModalities: ['text', 'image', 'video'],
                    supportsAgenticVideo: true,
                    inputLimits: { maxAttachments: 20, maxVideos: 10, maxInlineBytes: 25165824 },
                  }, {
                    id: 'openai/gpt-6.3-astra',
                    providerModel: 'gpt-6.3-astra',
                    displayName: 'GPT-6.3 Astra',
                    provider: 'openai',
                    type: 'llm',
                    supportsTools: true,
                    inputModalities: ['text', 'image', 'audio', 'video'],
                    videoUnderstanding: {
                      allowedExecutionModes: ['client', 'server'],
                      defaultExecutionMode: 'client',
                      reviewModes: ['auto', 'full', 'range'],
                      maxHostedVideoBytes: 500000000,
                      hostedFileExpirySeconds: 3600,
                      hostedToolStrategy: 'separate_review',
                    },
                  }],
                  defaultModel: 'google/gemini-3.8-flash',
                },
              },
            },
          },
          ...errorResponses(400, 401, 403, 429, 500),
        },
      },
    },
  },
};
