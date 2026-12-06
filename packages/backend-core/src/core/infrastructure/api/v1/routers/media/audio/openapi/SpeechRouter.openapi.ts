import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import { SynthesizeSpeechRequestSchema } from '../../../../requests/speech/SynthesizeSpeechRequestSchema.js';
import {
  binaryContent,
  downloadHeaders,
  errorResponses,
  httpError,
  jsonBody,
  jsonResponse,
  mediaOperation,
  userWriteSecurity,
} from '../../shared/openapi/MediaHttpSchemas.js';

const timedWord = z.object({
  text: z.string(),
  speaker: z.string().optional(),
  startSeconds: z.number().optional(),
  endSeconds: z.number().optional(),
});
export const transcriptionResult = z
  .object({
    text: z.string(),
    segments: z.array(timedWord.extend({ id: z.string() })).optional(),
    languages: z.array(z.object({ code: z.string() })).optional(),
    words: z.array(timedWord).optional(),
  })
  .meta({ id: 'TranscriptionResult' });
export const transcriptionEvent = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('transcript.delta'), delta: z.string() }),
    z.object({ type: z.literal('transcript.snapshot'), result: transcriptionResult }),
    z.object({ type: z.literal('transcript.completed'), result: transcriptionResult }),
    z.object({ type: z.literal('transcript.failure'), code: z.string(), message: z.string() }),
  ])
  .meta({ id: 'TranscriptionEvent' });

const modelCapability = z.object({
  id: z.string(),
  providerModel: z.string(),
  displayName: z.string(),
  modes: z.array(z.enum(['file', 'file-stream', 'live'])),
  settings: z.array(z.enum(['prompt', 'keywords', 'languages', 'mode', 'diarization', 'timestamps'])),
  languageHintMode: z.enum(['single', 'multiple']).optional(),
  languageHintFormat: z.literal('bcp47').optional(),
  maxKeywords: z.number().optional(),
  maxAudioSeconds: z.number().optional(),
  maxAnnotatedAudioSeconds: z.number().optional(),
  maxSessionMs: z.number().optional(),
  diarizationRequiresTimestamps: z.boolean().optional(),
  annotationExcludesKeywords: z.boolean().optional(),
  annotationsWithSmart: z.boolean().optional(),
  annotationsRequireCompletedFile: z.boolean()
    .optional()
    .describe('Speaker labels or timestamps require non-streamed file transcription.'),
  timestampGranularity: z.enum(['word', 'turn']).optional(),
  supportedLanguages: z.array(z.object({ code: z.string(), name: z.string() })).optional(),
  formats: z.array(z.string()),
  maxUploadBytes: z.number().optional(),
  delays: z.array(z.enum(['minimal', 'low', 'medium', 'high', 'xhigh'])).optional(),
  liveBehavior: z.enum(['continuous', 'committed-turn']).optional(),
  turnDetections: z.array(z.enum(['server_vad', 'manual'])).optional(),
});
const translationCapabilities = z.object({
  providers: z.array(z.object({
    id: z.string(),
    configured: z.boolean(),
    models: z.array(z.object({ id: z.string(), label: z.string() })),
    targetLanguages: z.array(z.object({ code: z.string(), label: z.string() })),
    supportsNoiseReduction: z.boolean(),
  })),
}).meta({ id: 'RealtimeTranslationCapabilities' });

export const transcriptionCapabilities = z
  .object({
    providers: z.array(
      z.object({
        id: z.string(),
        configured: z.boolean(),
        access: z.literal('unverified'),
        models: z.array(modelCapability),
      }),
    ),
    defaults: z.object({ file: z.string().optional(), live: z.string().optional() }),
    limits: z.object({
      sessionMs: z.number(),
      idleMs: z.number(),
      finalizationMs: z.number(),
      maxFrameBytes: z.number(),
    }),
  })
  .meta({ id: 'TranscriptionCapabilities' });

// Multipart wire fields differ from the coerced application DTO: arrays and booleans are strings.
const recognitionUpload = {
  type: 'object' as const,
  properties: {
    audio: { type: 'string' as const, format: 'binary' },
    file: { type: 'string' as const, format: 'binary' },
    platform: { type: 'string' as const, minLength: 1, maxLength: 80 },
    model: { type: 'string' as const, minLength: 1, maxLength: 160 },
    prompt: { type: 'string' as const, maxLength: 4096 },
    keywords: {
      type: 'string' as const,
      description: 'JSON array of up to 1000 strings, each 1–100 characters.',
      examples: ['["GAIA"]'],
    },
    languages: {
      type: 'string' as const,
      description: 'JSON array of up to 10 strings, each 1–35 characters.',
      examples: ['["en"]'],
    },
    mode: { type: 'string' as const, enum: ['verbatim', 'smart'] },
    diarization: { type: 'string' as const, enum: ['true', 'false'] },
    timestamps: { type: 'string' as const, enum: ['true', 'false'] },
    stream: { type: 'string' as const, enum: ['true', 'false'] },
  },
  oneOf: [{ required: ['audio'] }, { required: ['file'] }],
  additionalProperties: false,
};

export const speechHttpContract: HttpApiContract = {
  router: 'SpeechRouter',
  tags: [{ name: 'Speech', description: 'Speech synthesis, transcription and provider capabilities.' }],
  components: { schemas: { TranscriptionEvent: transcriptionEvent } },
  paths: {
    '/tts/synthesize': {
      post: mediaOperation('synthesizeSpeech', 'Synthesize speech audio', {
        tags: ['Speech'],
        security: userWriteSecurity,
        requestBody: jsonBody(SynthesizeSpeechRequestSchema, {
          text: 'Hello.',
          voiceName: 'alloy',
          platform: 'openai',
        }),
        responses: {
          200: {
            description: 'Audio bytes. Content-Type and inline filename follow the selected provider format.',
            content: binaryContent('audio/*'),
            headers: downloadHeaders,
          },
          ...errorResponses([400, 401, 403, 408, 422, 429, 500, 502, 503, 504]),
        },
      }),
    },
    '/translation/capabilities': {
      get: mediaOperation('getRealtimeTranslationCapabilities', 'Get live translation models and target languages', {
        tags: ['Speech'],
        responses: { 200: jsonResponse(translationCapabilities), ...errorResponses([401, 403, 500]) },
      }),
    },
    '/stt/capabilities': {
      get: mediaOperation('getTranscriptionCapabilities', 'Get transcription capabilities', {
        tags: ['Speech'],
        responses: { 200: jsonResponse(transcriptionCapabilities), ...errorResponses([401, 403, 500]) },
      }),
    },
    '/stt/recognize': {
      post: mediaOperation('recognizeSpeech', 'Transcribe uploaded audio', {
        tags: ['Speech'],
        security: userWriteSecurity,
        description:
          'Upload exactly one audio or file part. The configured upload limit is advertised by capabilities. stream=true selects SSE: named transcript.delta/snapshot/completed events contain JSON; transcript.failure reports errors after streaming begins. Closing the HTTP response cancels provider work. The stream has no replay cursor.',
        requestBody: { required: true, content: { 'multipart/form-data': { schema: recognitionUpload } } },
        responses: {
          200: {
            description: 'JSON transcript, or SSE when stream=true.',
            content: {
              'application/json': { schema: transcriptionResult, example: { text: 'Hello.' } },
              'text/event-stream': {
                'x-sse-data-schema': { $ref: '#/components/schemas/TranscriptionEvent' },
                schema: { type: 'string' },
                example:
                  'event: transcript.completed\ndata: {"type":"transcript.completed","result":{"text":"Hello."}}\n\n',
              },
            },
          },
          ...errorResponses([400, 401, 403, 408, 413, 415, 422, 429, 500, 502, 503, 504]),
          '4XX': jsonResponse(httpError, 'Additional transcription-provider client error forwarded by the adapter.'),
        },
      }),
    },
  },
};
