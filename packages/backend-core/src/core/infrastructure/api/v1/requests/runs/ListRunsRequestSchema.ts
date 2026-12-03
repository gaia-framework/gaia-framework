import { z } from 'zod';

/** Query strings use explicit boolean spellings; omission preserves the full listing. */
export const ActiveRunsOnlyQuerySchema = z.enum(['true', 'false']).default('false');

/** Omission includes both ordinary and delegated Runs. */
export const HasSubagentsQuerySchema = z.enum(['true', 'false']).optional();
