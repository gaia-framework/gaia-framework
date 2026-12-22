import { z } from 'zod';
import { timeZone } from '../Inputs.js';

export const briefingRequest = z.strictObject({
  provider: z.enum(['google', 'microsoft']),
  providerAccountId: z.string().min(1).max(200).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  timeZone,
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  lookbackHours: z.union([z.literal(12), z.literal(24)]),
  weekdaysOnly: z.boolean(),
});

export const mailBriefing = briefingRequest.extend({
  id: z.uuid(),
  status: z.enum(['scheduled', 'available', 'unavailable']),
  checkedAt: z.iso.datetime().optional(),
  unread: z.number().int().min(0).max(100).optional(),
  partial: z.boolean().optional(),
});

const identifier = z.string().min(1).max(512).regex(/^[\w=+@.~!-]+$/u)
  .refine(value => value !== '.' && value !== '..');
export const followRequest = z.strictObject({
  provider: z.enum(['google', 'microsoft']),
  providerAccountId: z.string().min(1).max(200).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  messageId: identifier,
  version: z.string().min(1).max(1024).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  expectedEmail: z.email().max(254),
  dueAt: z.iso.datetime().describe('Future UTC instant up to 90 days ahead.'),
  timeZone,
});

export const mailFollowUp = followRequest.omit({ version: true }).extend({
  id: z.uuid(),
  status: z.enum(['waiting', 'due', 'reply', 'check', 'unavailable', 'expired']),
  checkedAt: z.iso.datetime().optional(),
});
