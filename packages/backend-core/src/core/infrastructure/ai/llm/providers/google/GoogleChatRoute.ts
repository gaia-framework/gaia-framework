import { createHash } from 'node:crypto';
import type { GoogleGenAiConnection } from '../../../google/GoogleGenAiConnection.js';

export const developerChatRoute = { provider: 'google', checkpoint: 'google_generate_content' } as const;

export type GoogleChatRoute = typeof developerChatRoute | {
  readonly provider: 'vertex';
  readonly checkpoint: 'vertex_generate_content';
  readonly transportIdentity: string;
};

export function googleChatRoute(connection: GoogleGenAiConnection): GoogleChatRoute {
  if (connection.kind === 'developer') return developerChatRoute;

  return {
    provider: 'vertex',
    checkpoint: 'vertex_generate_content',
    transportIdentity: createHash('sha256').update(JSON.stringify(['vertex', connection.project, connection.location])).digest('hex'),
  };
}
