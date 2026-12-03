import { z } from 'zod';
import { GenerationSchema, IdentitySchema } from '../bindings.js';

const callback = (protocol: string) => z.string().url().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === protocol && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
});

/** Private supervisor configuration travels separately from the replayable operation. */
export const WorkspaceConnectionAuthoritySchema = z.object({
  workspaceId: IdentitySchema,
  generation: GenerationSchema,
  token: z.string().min(16).max(8192),
  refreshToken: z.string().min(16).max(8192),
  expiresAt: z.string().datetime(),
  httpUrl: callback('https:'),
  websocketUrl: callback('wss:'),
  caPem: z.string().max(16384).refine(value => value.startsWith('-----BEGIN CERTIFICATE-----') && !value.includes('PRIVATE KEY')).optional(),
}).strict();
export type WorkspaceConnectionAuthority = z.infer<typeof WorkspaceConnectionAuthoritySchema>;
