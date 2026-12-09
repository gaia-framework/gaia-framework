import { MAX_SYNTHESIS_AUDIO_BYTES } from '../../../../domain/models/speech/SpeechSynthesis.js';
import { createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';

export async function requestSpeechWav(endpoint: string, key: string, model: string, text: string, voice: string, abortSignal?: AbortSignal) {
  const deadline = AbortSignal.timeout(120_000);
  const signal = abortSignal ? AbortSignal.any([deadline, abortSignal]) : deadline;

  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: text, voice, response_format: 'wav' }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw createAIExecutionFailure(response.status === 429 ? 'provider_rate_limited' : 'provider_unavailable');
  }

  let size = 0;
  const chunks: Uint8Array[] = [];

  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_SYNTHESIS_AUDIO_BYTES) throw createAIExecutionFailure('provider_unavailable');

    chunks.push(chunk);
  }

  const audio = Buffer.concat(chunks, size);
  if (audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') {
    throw createAIExecutionFailure('provider_unavailable');
  }

  return { audio, mimeType: 'audio/wav', extension: 'wav' };
}
