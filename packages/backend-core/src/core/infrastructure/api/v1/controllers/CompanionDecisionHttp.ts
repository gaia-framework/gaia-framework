import type { Response } from 'express';
import type { z } from 'zod';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { AuthenticatedRequest } from '../../../../../shared/types/authTypes.js';
import type { Direction } from '../../../../domain/models/voice/CompanionDirection.js';
import { VoiceCompanionDirectionSchema } from '../requests/voice/VoiceSessionHttpRequestSchemas.js';

/** Share request cancellation and strict output filtering across the two authenticated routes. */
export async function respondWithDirection<T>(
  req: AuthenticatedRequest, res: Response, schema: z.ZodType<T>, surface: 'voice' | 'run',
  decide: (userId: string, input: T, signal: AbortSignal) => Promise<Direction>,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (!req.is('application/json')) {
    res.status(415).json({ error: 'Expected a JSON request.' });
    return;
  }
  const input = schema.safeParse(req.body);
  if (!input.success) {
    res.status(422).json({ error: `Invalid ${surface} companion context.` });
    return;
  }

  const controller = new AbortController();
  const close = () => controller.abort();
  const unavailable = surface === 'voice' ? 'Voice companion unavailable.' : 'Run companion unavailable.';
  res.once('close', close);
  try {
    const result = await decide(req.userId, input.data, controller.signal);
    if (controller.signal.aborted) return;
    const direction = VoiceCompanionDirectionSchema.safeParse(result);
    if (!direction.success) throw new AppError(503, unavailable);
    res.json(direction.data);
  } catch (error) {
    if (controller.signal.aborted) return;
    const status = error instanceof AppError && [404, 409, 429, 503].includes(error.statusCode) ? error.statusCode : 500;
    res.status(status).json({ error: status < 500 && error instanceof AppError ? error.message : unavailable });
  } finally {
    res.off('close', close);
  }
}
