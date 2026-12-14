import { z } from 'zod';
import { CompanionActivitySchema, CompanionDirectionContextSchema } from '../voice/VoiceSessionHttpRequestSchemas.js';

export const RunCompanionRequestSchema = z.union([
  CompanionDirectionContextSchema.extend({ dialogue: z.literal(true), personalize: z.boolean().optional() }),
  CompanionDirectionContextSchema.extend({ activity: CompanionActivitySchema }),
]);
