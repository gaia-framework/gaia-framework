import { SpeechSynthesisError } from '../../../../../domain/errors/SpeechSynthesisError.js';
import { MAX_SYNTHESIS_AUDIO_BYTES } from '../../../../../domain/models/speech/SpeechSynthesis.js';
import { validateWave } from '../WaveAudioValidation.js';

export const googleTtsModels = [
  {
    id: 'google/gemini-3.8-flash-lite-tts',
    providerModel: 'gemini-3.8-flash-lite-tts',
    displayName: 'Gemini 3.8 Flash-Lite TTS',
    provider: 'google',
    type: 'text_to_speech',
    supportsInstructions: true,
  },
  {
    id: 'google/gemini-3.8-flash-tts',
    providerModel: 'gemini-3.8-flash-tts',
    displayName: 'Gemini 3.8 Flash TTS',
    provider: 'google',
    type: 'text_to_speech',
    supportsInstructions: true,
  },
] as const;

export const googleTtsVoices = [
  'Zephyr',
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Leda',
  'Orus',
  'Aoede',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
] as const;

export function googleTtsRequest(
  text: string,
  voice = 'Kore',
  model?: string,
  instructions?: string,
  provider: 'google' | 'vertex' = 'google',
) {
  const selected =
    model === undefined
      ? googleTtsModels[0]
      : googleTtsModels.find((item) => `${provider}/${item.providerModel}` === model || item.providerModel === model);

  if (
    !selected ||
    !(googleTtsVoices as readonly string[]).includes(voice) ||
    !text.trim() ||
    Buffer.byteLength(text) > 131_072 ||
    Buffer.byteLength(instructions ?? '') > 32_768
  ) {
    throw new SpeechSynthesisError('validation');
  }

  return {
    model: selected.providerModel,
    store: false as const,
    input: [
      {
        type: 'user_input' as const,
        content: [
          {
            type: 'text' as const,
            text,
            ...(instructions && {
              annotations: [{ type: 'speech_metadata' as const, style: instructions }],
            }),
          },
        ],
      },
    ],
    response_format: { type: 'audio' as const, mime_type: 'audio/wav' as const },
    generation_config: { speech_config: [{ voice }] },
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function parseGoogleTtsResponse(value: unknown, model: string): Buffer {
  const response = record(value);

  if (
    response.status !== 'completed' ||
    (response.model !== undefined && response.model !== model)
  ) {
    const failure = record(response.error);
    const code = failure.code;
    throw new SpeechSynthesisError(
      code === 'SAFETY' || code === 'PROHIBITED_CONTENT' || code === 'CONTENT_FILTERED'
        ? 'moderation'
        : 'invalid_output',
    );
  }

  const steps = Array.isArray(response.steps) ? response.steps.map(record) : [];
  const audio = steps
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => (Array.isArray(step.content) ? step.content.map(record) : []))
    .filter((content) => content.type === 'audio');
  if (audio.length > 1) throw new SpeechSynthesisError('invalid_output');

  const output = audio[0] ?? record(response.output_audio);
  return decodeGoogleTtsAudio(output.data, output.mime_type);
}

export function decodeGoogleTtsAudio(data: unknown, mimeType: unknown): Buffer {
  if (
    (mimeType !== undefined && mimeType !== 'audio/wav') ||
    typeof data !== 'string' ||
    !data.length ||
    data.length > Math.ceil(MAX_SYNTHESIS_AUDIO_BYTES / 3) * 4 ||
    data.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  ) {
    throw new SpeechSynthesisError('invalid_output');
  }

  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_SYNTHESIS_AUDIO_BYTES || bytes.toString('base64') !== data)
    throw new SpeechSynthesisError('invalid_output');

  validateWave(bytes);
  return bytes;
}

/** Applied inside a request-owned worker before SDK JSON parsing, including error bodies. */
export async function boundedGoogleResponse(
  response: Response,
  limit = 48 * 1024 * 1024,
): Promise<Response> {
  const reader = response.body?.getReader();
  if (!reader) throw new SpeechSynthesisError('invalid_output');

  const chunks: Uint8Array[] = [];
  let length = 0;

  try {
    if (Number(response.headers.get('content-length')) > limit)
      throw new SpeechSynthesisError('invalid_output');

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new SpeechSynthesisError('invalid_output');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  return new Response(Buffer.concat(chunks, length), {
    status: response.status,
    headers: response.headers,
  });
}

export function normalizeGoogleTtsError(error: unknown): SpeechSynthesisError {
  if (error instanceof SpeechSynthesisError) return error;

  const details = record(error);
  const status = details.status ?? details.statusCode;

  if (status === 401 || status === 403) return new SpeechSynthesisError('access');
  if (status === 429) return new SpeechSynthesisError('quota');
  if (status === 400 || status === 404 || status === 422)
    return new SpeechSynthesisError('validation');
  return new SpeechSynthesisError('transport');
}
