import { z } from 'zod';

export const WebSocketRenewalRequestSchema = z.object({ challenge: z.string().min(1).max(12_000) }).strict();
