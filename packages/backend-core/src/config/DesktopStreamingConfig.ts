import { z } from 'zod';
import { LiveKitConnectionConfig } from './LiveKitConnectionConfig.js';

export const DesktopStreamingConfig = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.enum(['https', 'disabled']) }),
  z.strictObject({
    provider: z.literal('livekit'),
    profileIds: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,62}$/)).min(1).max(256).optional(),
    connectionSource: z.enum(['realtimeMedia', 'voiceMedia', 'explicit']).default('realtimeMedia'),
    connection: LiveKitConnectionConfig.optional(),
  }),
]).superRefine((value, ctx) => {
  if (value.provider === 'livekit' && (value.connectionSource === 'explicit') !== !!value.connection) {
    ctx.addIssue({ code: 'custom', path: ['connection'], message: 'Specify a desktop LiveKit connection only with connectionSource: explicit' });
  }
});

type DesktopConfig = Extract<z.output<typeof DesktopStreamingConfig>, { provider: 'livekit' }>;
export type DesktopRoomConnection = z.output<typeof LiveKitConnectionConfig>;

/** Resolve credentials without enabling cameras, voice, recording or webhooks. */
export function desktopRoomConnection(config: DesktopConfig, realtime: unknown, voice: unknown): DesktopRoomConnection {
  const voiceConfig = voice as { livekit?: { connectionSource?: string; connection?: unknown } } | undefined;
  let source = realtime;
  if (config.connectionSource === 'explicit') source = config.connection;
  else if (config.connectionSource === 'voiceMedia' && voiceConfig?.livekit?.connectionSource === 'explicit') {
    source = voiceConfig.livekit.connection;
  }
  const fields = (source ?? {}) as Partial<DesktopRoomConnection>;
  const parsed = LiveKitConnectionConfig.safeParse({
    deployment: fields.deployment,
    apiUrl: fields.apiUrl,
    websocketUrl: fields.websocketUrl,
    apiKey: fields.apiKey,
    apiSecret: fields.apiSecret,
  });
  if (!parsed.success) throw new Error('Desktop streaming requires a configured LiveKit connection');
  const api = new URL(parsed.data.apiUrl);
  const signal = new URL(parsed.data.websocketUrl);
  if (api.protocol !== 'https:' || signal.protocol !== 'wss:' || /[?#]/.test(api.href) || /[?#]/.test(signal.href)) {
    throw new Error('Desktop streaming requires HTTPS and WSS endpoints without query parameters or fragments');
  }

  return parsed.data;
}
