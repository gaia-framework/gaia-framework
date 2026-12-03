import OpenAI from 'openai';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

type Failure = Extract<VoiceProviderEvent, { type: 'error' }>;

export type LiveStartupStage = 'offer' | 'create' | 'sideband' | 'answer' | 'provider_ready';

/** Provider codes describe transport/account failures, never conversational intent. */
export function liveStartupFailure(error: unknown, stage: LiveStartupStage): Failure {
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

  // Do not forward the SDK body, headers, URL, or message: they can contain credentials or input.
  if (error.status === 429 && (error.code === 'credit_balance_exhausted'
    || error.code === 'insufficient_quota' || error.type === 'insufficient_quota')) {
    return {
      ...failure,
      code: 'live_provider_quota_exhausted',
      recoverable: false,
      message: 'OpenAI API credits or quota are exhausted. Restore the API balance or quota, then connect again.'
    };
  }

  if (error.status === 401)
    return {
      ...failure,
      code: 'live_provider_authentication_failed',
      recoverable: false,
      message: 'OpenAI rejected the configured API credentials. Check the API key, then connect again.'
    };
  if (error.status === 403)
    return {
      ...failure,
      code: 'live_provider_access_denied',
      recoverable: false,
      message: 'The configured OpenAI API account cannot access this voice service. Check its access, then connect again.'
    };
  if ([400, 404, 422].includes(error.status ?? 0))
    return {
      ...failure,
      code: 'live_provider_configuration_invalid',
      recoverable: false,
      message: 'OpenAI rejected the voice session configuration. Check the configured model and voice before connecting again.'
    };
  if (error.status === 429)
    return {
      ...failure,
      code: 'live_provider_rate_limited',
      message: 'OpenAI temporarily limited voice requests. Reconnecting shortly.'
    };

  return failure;
}
