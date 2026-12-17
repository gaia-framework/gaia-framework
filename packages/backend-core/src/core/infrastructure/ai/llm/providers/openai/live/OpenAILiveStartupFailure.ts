import OpenAI from 'openai';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

type Failure = Extract<VoiceProviderEvent, { type: 'error' }>;

export type LiveStartupStage = 'offer' | 'create' | 'sideband' | 'answer' | 'provider_ready';

const startupMessages = {
  openai: {
    quota: 'OpenAI API credits or quota are exhausted. Restore the API balance or quota, then connect again.',
    authentication: 'OpenAI rejected the configured API credentials. Check the API key, then connect again.',
    access: 'The configured OpenAI API account cannot access this voice service. Check its access, then connect again.',
    configuration: 'OpenAI rejected the voice session configuration. Check the configured model and voice before connecting again.',
    rateLimit: 'OpenAI temporarily limited voice requests. Reconnecting shortly.'
  },
  azure: {
    quota: 'Azure voice quota is exhausted. Check the deployment quota before connecting again.',
    authentication: 'Azure rejected the voice credentials. Check that the API key belongs to the configured Azure resource.',
    access: 'Azure denied access to voice. Check permissions and network access for the configured Azure resource.',
    configuration: 'Azure could not start this voice session. Check the resource endpoint, deployment name and selected voice.',
    rateLimit: 'Azure temporarily limited voice requests. Reconnecting shortly.'
  }
};

/** Provider codes describe transport/account failures, never conversational intent. */
export function liveStartupFailure(error: unknown, stage: LiveStartupStage, provider: keyof typeof startupMessages): Failure {
  const failure: Failure = {
    type: 'error',
    code: 'live_rtc_startup_failed',
    message: 'The voice media connection could not continue.',
    fatal: true,
    recoverable: true,
    diagnostic: { stage }
  };

  if (!(error instanceof OpenAI.APIError))
    return failure;

  failure.diagnostic = { stage, httpStatus: error.status };
  const messages = startupMessages[provider];

  // Do not forward the SDK body, headers, URL, or message: they can contain credentials or input.
  if (error.status === 429 && (error.code === 'credit_balance_exhausted'
    || error.code === 'insufficient_quota' || error.type === 'insufficient_quota')) {
    return {
      ...failure,
      code: 'live_provider_quota_exhausted',
      recoverable: false,
      message: messages.quota
    };
  }

  if (error.status === 401)
    return {
      ...failure,
      code: 'live_provider_authentication_failed',
      recoverable: false,
      message: messages.authentication
    };
  if (error.status === 403)
    return {
      ...failure,
      code: 'live_provider_access_denied',
      recoverable: false,
      message: messages.access
    };
  if ([400, 404, 422].includes(error.status ?? 0))
    return {
      ...failure,
      code: 'live_provider_configuration_invalid',
      recoverable: false,
      message: messages.configuration
    };
  if (error.status === 429)
    return {
      ...failure,
      code: 'live_provider_rate_limited',
      message: messages.rateLimit
    };

  return failure;
}
