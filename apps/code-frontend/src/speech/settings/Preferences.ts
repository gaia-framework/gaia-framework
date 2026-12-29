import type { SpeechOptions, VoiceChoice, VoiceOption } from '@gaia-framework/code-preview-client';

export type Preferences = { tts?: VoiceChoice; calls?: VoiceChoice; codingModel?: string };

export function choose(options: VoiceOption[], saved?: VoiceChoice): VoiceChoice | undefined {
  if (saved && !options.some((x) => x.provider === saved.provider)) return undefined;
  const model =
    options.find((x) => x.provider === saved?.provider && x.model === saved?.model) ??
    options.find((x) => x.provider === saved?.provider) ??
    options[0];
  if (!model?.voices.length) return;
  const supported = (id?: string) => model.voices.find((v) => v.id === id)?.id;
  const voice = supported(saved?.voice) ?? supported(model.defaultVoice) ?? model.voices[0].id;
  return { provider: model.provider, model: model.model, voice };
}

const providerNames: Record<string, string> = {
  openai: 'OpenAI',
  google: 'Google',
  vertex: 'Vertex AI',
  xai: 'xAI',
  azure: 'Azure',
  elevenlabs: 'ElevenLabs',
  amazon: 'Amazon',
  minimax: 'MiniMax',
  meta: 'Meta',
};

export function providerLabel(name: string) {
  return providerNames[name] ?? name;
}

function choiceId(value: unknown) {
  return typeof value === 'string' && value.trim() && !/\p{Cc}/u.test(value) ? value : undefined;
}

function voiceChoice(value: unknown): VoiceChoice | undefined {
  if (!value || typeof value !== 'object') return;
  const provider = 'provider' in value && choiceId(value.provider);
  const model = 'model' in value && choiceId(value.model);
  const voice = 'voice' in value && choiceId(value.voice);
  if (provider && model && voice) return { provider, model, voice };
}

function readPreferences(key: string): Preferences {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!data || typeof data !== 'object') return {};
    return {
      tts: 'tts' in data ? voiceChoice(data.tts) : undefined,
      calls: 'calls' in data ? voiceChoice(data.calls) : undefined,
      codingModel: 'codingModel' in data ? choiceId(data.codingModel) : undefined,
    };
  } catch {
    return {};
  }
}

export function defaultModel(scope?: string) {
  return readPreferences('code.speech.v1.' + scope).codingModel;
}

export function preferences(key: string, options: SpeechOptions): Preferences {
  const data = readPreferences(key);
  return {
    tts: choose(options.tts, data.tts),
    calls: choose(options.calls, data.calls),
    codingModel: data.codingModel,
  };
}

// A disabled provider is intentionally absent in the active preferences.
// Keep that preference on disk until the user actually picks a replacement.
export function savePreferences(key: string, next: Preferences) {
  const previous = readPreferences(key);
  localStorage.setItem(
    key,
    JSON.stringify({
      codingModel: choiceId(next.codingModel),
      tts: voiceChoice(next.tts) ?? previous.tts,
      calls: voiceChoice(next.calls) ?? previous.calls,
    }),
  );
}

export function bytes(value: string) {
  const text = atob(value);
  const result = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) result[i] = text.codePointAt(i)!;
  return result;
}
