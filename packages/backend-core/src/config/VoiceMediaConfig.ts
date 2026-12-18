import { z } from 'zod';
import { LiveKitConnectionConfig } from './LiveKitConnectionConfig.js';

const reasoningEffort = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const singleDecisionTimeout = z.preprocess(value => typeof value === 'string' ? Number(value) : value,
  z.number().int().min(500).max(8_000));

export const VoiceMediaConfig = z.object({
  companionModel: z.string().trim().max(200).regex(/^[^\s/]+\/[^\s]+$/).default('openai/gpt-6-luna')
    .describe('Model for optional voice companion reactions. Use a provider/model ID. OpenAI GPT-6 Luna uses Decisions. Other models must support structured JSON.'),
  delegationMode: z.enum(['client', 'responses']).default('client'),
  responsesModel: z.string().trim().min(1).default('gpt-6.2-sol'),
  standbyTimeoutSeconds: z.preprocess(value => {
    if (typeof value !== 'string')
      return value;

    return value.trim() ? Number(value) : undefined;
  }, z.number().int().min(5).max(60).optional()).describe('OpenAI WebRTC standby timeout in seconds. Omit to start and remain active.'),
  singleDecisionTools: z.boolean().default(true),
  speculativeToolPlanningShadow: z.boolean().default(false)
    .describe('Evaluate speculative tool plans for diagnostics only. Shadow plans cannot execute tools or authorize actions.'),
  singleDecisionTimeoutMs: singleDecisionTimeout.default(8_000)
    .describe('Maximum wait for the optional first-tool decision before ordinary intent review. Does not time out the tool or approval.'),
  singleDecisionTimeoutOverrides: z.record(z.string().regex(/^[^\s/*]+\/[^\s*]+$/), singleDecisionTimeout).default({})
    .describe('First-tool decision timeouts in milliseconds by exact reasoning model ID (provider/model). Other models use singleDecisionTimeoutMs.'),
  scopedIntentReview: z.boolean().default(false),
  /** Optional backend model overrides for new Live sessions; ordinary Runs are unchanged. */
  backendModels: z.object({
    intent: z.string().trim().regex(/^[^\s/]+\/[^\s]+$/).optional(),
    intentReasoningEffort: reasoningEffort.optional(),
    run: z.string().trim().regex(/^[^\s/]+\/[^\s]+$/).optional(),
    runReasoningEffort: reasoningEffort.optional(),
  }).strict().refine(value => !value.intentReasoningEffort || !!value.intent,
    'An intent reasoning effort requires an explicit intent model')
    .refine(value => !value.runReasoningEffort || !!value.run,
      'A Run reasoning effort requires an explicit Run model').optional(),
  /** Explicit development rollback only. Never selected after a failed provider WebRTC startup. */
  primaryWebSocketRollback: z.boolean().default(false),
  worker: z.object({
    mode: z.enum(['inline', 'supervised', 'external']).default('supervised'),
    endpoints: z.preprocess(value => {
      if (typeof value !== 'string')
        return value;

      if (value.trim().startsWith('[')) {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }

      return value.split(',').map(item => item.trim()).filter(Boolean);
    }, z.array(z.string().url()).default([])),
    sharedSecret: z.preprocess(value => value === '' ? undefined : value, z.string().min(32).optional()),
    maxSessions: z.coerce.number().int().min(1).max(100).default(10),
  }).strict().prefault({}),
  livekit: z.object({
    connectionSource: z.enum(['realtimeMedia', 'explicit']).default('realtimeMedia'),
    connection: z.preprocess(value => value && typeof value === 'object'
      && !Object.entries(value).some(([key, item]) => key !== 'deployment' && item !== '' && item != null) ? undefined : value,
      LiveKitConnectionConfig.optional()),
  }).strict().prefault({}),
}).strict().prefault({}).superRefine((value, ctx) => {
  if (value.worker.mode === 'external' && (!value.worker.endpoints.length || !value.worker.sharedSecret)) {
    ctx.addIssue({
      code: 'custom',
      path: ['worker'],
      message: 'External voice workers require endpoints and a shared secret of at least 32 characters'
    });
  }
  if (value.livekit.connectionSource === 'explicit' && !value.livekit.connection) {
    ctx.addIssue({
      code: 'custom',
      path: ['livekit', 'connection'],
      message: 'Explicit LiveKit connection settings are required'
    });
  }
  for (const endpoint of value.worker.endpoints) {
    const url = new URL(endpoint);
    const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);

    if (url.username || url.password || url.search || url.hash
      || !(['https:', 'wss:'].includes(url.protocol)
        || loopback
        && ['http:', 'ws:'].includes(url.protocol))) {
      ctx.addIssue({
        code: 'custom',
        path: ['worker', 'endpoints'],
        message: 'Voice worker endpoints require TLS except on loopback, and cannot contain credentials or queries'
      });
    }
  }
});
