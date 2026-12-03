import { z } from 'zod';

function endpoint(protocols: readonly string[]) {
  return z.string().max(512).refine(value => {
    try {
      const url = new URL(value);

      return protocols.includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'A valid LiveKit URL with the correct protocol and no embedded credentials is required');
}

/** Connection validation is independent of camera enablement, webhooks and storage. */
export const LiveKitConnectionConfig = z.object({
  deployment: z.enum(['self_hosted', 'cloud']).default('self_hosted'),
  apiUrl: endpoint(['http:', 'https:']),
  websocketUrl: endpoint(['ws:', 'wss:']),
  apiKey: z.string().min(1).max(256),
  apiSecret: z.string().min(1).max(4096),
}).strict().superRefine((connection, context) => {
  if (connection.deployment !== 'cloud')
    return;

  for (const [field, protocol] of [['apiUrl', 'https:'], ['websocketUrl', 'wss:']] as const) {
    const value = connection[field];

    if (URL.canParse(value) && new URL(value).protocol !== protocol) {
      context.addIssue({ code: 'custom', path: [field], message: 'LiveKit Cloud requires TLS URLs' });
    }
  }
});
