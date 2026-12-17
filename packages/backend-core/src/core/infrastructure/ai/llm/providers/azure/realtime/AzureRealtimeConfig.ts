import type { ConfigService } from '@gaia-framework/config';
import type { RealtimeApiTool } from '../../../../../../domain/models/tools/LLMTool.js';
import { DEFAULT_OPENAI_REALTIME_MODEL } from '../../openai/realtime/OpenAIRealtimeConfig.js';

type Endpoint = { endpoint?: string; endpointKey?: string; deployment?: string };

export function azureRealtimeConfig(config: ConfigService) {
  const settings = config.getOptional<Endpoint>('ai.llm.providers.azure.endpoints.realtimeWss');
  const apiKey = settings?.endpointKey?.trim();
  const url = URL.parse(settings?.endpoint?.trim() ?? '');
  const deployment = settings?.deployment?.trim() || DEFAULT_OPENAI_REALTIME_MODEL;
  if (!apiKey || !url || !['https:', 'wss:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash || !/^[a-z0-9][a-z0-9._-]*$/i.test(deployment)) return;

  // Accept both the resource root and the previously documented preview path.
  // Preserve any gateway prefix before /openai.
  const { pathname } = url;
  let end = pathname.length;
  while (end > 0 && pathname[end - 1] === '/') end--;
  const path = pathname.slice(0, end);
  url.protocol = 'wss:';
  url.pathname = path.replace(/\/openai(?:\/v1)?(?:\/realtime)?$/, '') + '/openai/v1/realtime';
  url.searchParams.set('model', deployment);
  return { url: url.toString(), apiKey };
}

export function azureSessionUpdate(audio: boolean, voice: string, instructions: string, tools: RealtimeApiTool[]) {
  const format = { type: 'audio/pcm', rate: 24000 };
  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      output_modalities: [audio ? 'audio' : 'text'],
      ...(audio && {
        audio: {
          input: {
            format,
            transcription: { model: 'whisper-1' },
            turn_detection: { type: 'server_vad' },
          },
          output: { format, voice },
        },
      }),
      tools,
      tool_choice: 'auto',
      instructions,
    },
  };
}

export function azureRealtimeStartupError(status?: number) {
  if (status === 401 || status === 403)
    return new Error('Azure Realtime access was denied. Check the key and resource permissions.');
  if (status === 400 || status === 404)
    return new Error('Azure Realtime is unavailable. Verify the resource and deployment for gpt-realtime-2.1.');
  if (status === 429)
    return new Error('Azure Realtime is busy or has reached its quota. Try again later.');
  return new Error('Could not connect to Azure Realtime. Check the resource and try again.');
}
