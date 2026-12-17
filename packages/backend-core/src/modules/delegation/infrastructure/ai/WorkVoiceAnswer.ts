import { z } from 'zod';

// Reuse managed voice's exact-answer path for status-only requests. Never
// pass user-controlled titles, identifiers or provider output to readback.
const status = z.object({
  // Matching a single record says nothing about which details the caller requested.
  statusOnly: z.literal(true),
  resolution: z.literal('matched'),
  partial: z.array(z.string()).max(0),
  work: z.object({
    type: z.literal('assignment'),
    status: z.enum([
      'proposed',
      'monitoring',
      'waiting',
      'review',
      'paused',
      'running',
      'completed',
      'failed',
      'stopped',
      'expired',
      'uncertain',
    ]),
    done: z.int().nonnegative(),
    total: z.int().positive(),
    needsDecision: z.boolean(),
  }),
});

export function workVoiceAnswer(value: unknown): string | undefined {
  const parsed = status.safeParse(value);
  if (!parsed.success) return undefined;
  const { work } = parsed.data;
  if (work.done > work.total || (work.status === 'completed' && work.done !== work.total)) return undefined;
  if (work.status === 'completed' && work.needsDecision)
    return 'The assignment needs another check. Review the evidence in Activity.';
  const state = work.status === 'review' ? 'in review' : work.status;
  const next = work.needsDecision ? ' It needs your attention in Activity.' : '';
  return `The assignment is ${state}. ${work.done} of ${work.total} ${work.total === 1 ? 'step' : 'steps'} complete.${next}`;
}
