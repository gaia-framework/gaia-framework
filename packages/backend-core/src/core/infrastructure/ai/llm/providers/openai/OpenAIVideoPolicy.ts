import { MAX_HOSTED_VIDEO_BYTES } from '../../../../../domain/models/media/VideoUpload.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VideoUnderstandingCapabilities } from '../../../../../domain/models/llms/LLMInfo.js';

export function openAIVideoPolicy(config: ConfigService): VideoUnderstandingCapabilities {
  const path = 'ai.llm.providers.openai.videoUnderstanding';
  const settings = config.getOptional?.<Partial<VideoUnderstandingCapabilities>>(path);
  const allowedExecutionModes = [...new Set(settings?.allowedExecutionModes ?? ['client' as const])];
  const defaultExecutionMode = settings?.defaultExecutionMode ?? allowedExecutionModes[0];

  if (!allowedExecutionModes.includes(defaultExecutionMode)) {
    throw new Error('OpenAI video defaultExecutionMode must be one of allowedExecutionModes.');
  }

  return {
    allowedExecutionModes,
    defaultExecutionMode,
    reviewModes: ['auto', 'full', 'range'],
    ...(allowedExecutionModes.includes('server') && {
      maxHostedVideoBytes: Math.min(settings?.maxHostedVideoBytes ?? MAX_HOSTED_VIDEO_BYTES, MAX_HOSTED_VIDEO_BYTES),
      hostedFileExpirySeconds: settings?.hostedFileExpirySeconds ?? 3600,
      hostedToolStrategy: 'separate_review' as const,
    }),
  };
}
