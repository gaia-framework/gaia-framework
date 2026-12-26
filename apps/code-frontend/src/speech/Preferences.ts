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

export function defaultModel(scope?: string) {
  try {
    const saved = JSON.parse(localStorage.getItem('code.speech.v1.' + scope) ?? '{}');
    if (typeof saved?.codingModel === 'string') return saved.codingModel as string;
  } catch {
    /* Use host default. */
  }
}

export function preferences(key: string, options: SpeechOptions): Preferences {
  let data: Preferences | undefined;
  try {
    data = JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    /* Private windows can disable storage. */
  }
  return {
    tts: choose(options.tts, data?.tts),
    calls: choose(options.calls, data?.calls),
    codingModel: typeof data?.codingModel === 'string' ? data.codingModel : undefined,
  };
}

// A disabled provider is intentionally absent in the active preferences.
// Keep that preference on disk until the user actually picks a replacement.
export function savePreferences(key: string, next: Preferences) {
  let previous: Preferences | undefined;
  const raw = localStorage.getItem(key);
  if (raw) {
    try {
      previous = JSON.parse(raw);
    } catch {
      // A successful edit can replace invalid stored preferences.
    }
  }
  localStorage.setItem(
    key,
    JSON.stringify({
      ...next,
      tts: next.tts ?? previous?.tts,
      calls: next.calls ?? previous?.calls,
    }),
  );
}

export function bytes(value: string) {
  const text = atob(value);
  const result = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) result[i] = text.charCodeAt(i);
  return result;
}
