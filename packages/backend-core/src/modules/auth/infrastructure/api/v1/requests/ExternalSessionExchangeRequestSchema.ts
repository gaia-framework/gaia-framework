import { z } from 'zod';
import { BOT_EXTERNAL_IDENTITY_PROVIDERS } from '../../../../application/services/external-sessions/ExternalSessionExchangeService.js';

export const ExternalSessionExchangeRequestSchema = z.object({
  provider: z.enum(BOT_EXTERNAL_IDENTITY_PROVIDERS),
  providerUserId: z.string().trim().min(1).max(256),
}).strict();
