import { z } from 'zod';
import {
  USER_SESSION_APP_STATES,
  USER_SESSION_CLIENT_CLASSES,
  USER_SESSION_PLATFORMS,
  USER_SESSION_VISIBILITY_STATES,
} from '../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';

const userEventCursorsSchema = z.object({
  insight: z.number().int().nonnegative().optional(),
  conversation: z.number().int().nonnegative().optional(),
  notification: z.number().int().nonnegative().optional(),
}).partial();

const userEventsSubscribePayloadSchema = z.object({
  afterSequence: z.number().int().nonnegative().nullable().optional(),
  cursors: userEventCursorsSchema.optional(),
}).optional();

const userSessionPresencePayloadSchema = z.object({
  deviceId: z.string().min(1),
  sessionId: z.string().min(1),
  platform: z.enum(USER_SESSION_PLATFORMS),
  clientClass: z.enum(USER_SESSION_CLIENT_CLASSES),
  appState: z.enum(USER_SESSION_APP_STATES),
  activeConversationId: z.string().min(1).nullable(),
  visibilityState: z.enum(USER_SESSION_VISIBILITY_STATES).nullable(),
  hasFocus: z.boolean(),
  lastInteractionAt: z.string().datetime().nullable(),
  seq: z.number().int().nonnegative(),
});

export const userSessionPresenceEnvelopeSchema = z.object({
  type: z.enum(['presence.hello', 'presence.update', 'presence.heartbeat']),
  payload: userSessionPresencePayloadSchema,
});

export const userSessionPingEnvelopeSchema = z.object({
  type: z.literal('ping'),
  payload: z.object({
    clientTime: z.string().datetime().optional(),
  }).optional(),
});

export const userSessionUserEventsSubscribeEnvelopeSchema = z.object({
  type: z.literal('user_events.subscribe'),
  payload: userEventsSubscribePayloadSchema,
});

export type UserSessionPresenceEnvelope = z.infer<typeof userSessionPresenceEnvelopeSchema>;
export type UserSessionPingEnvelope = z.infer<typeof userSessionPingEnvelopeSchema>;
export type UserSessionUserEventsSubscribeEnvelope = z.infer<typeof userSessionUserEventsSubscribeEnvelopeSchema>;
