import type { ConfigService } from '@gaia-framework/config';
import type { SpeechProviderFactory } from '../../../core/domain/factories/speech/SpeechProviderFactory.js';
import type { VoiceModel } from '../../../core/domain/models/voice/VoiceSession.js';
import type { SpeechAppService } from '../../../core/application/services/media/SpeechAppService.js';
import type { VoiceService } from '../../../core/domain/services/media/VoiceService.js';
import type { VoiceModelCatalogService } from '../../../core/application/services/voice/session/VoiceModelCatalogService.js';
import type { SpeechAudioInspector } from '../../../core/domain/ports/speech/SpeechAudioInspector.js';
import type { UserService } from '../../../modules/user/domain/services/UserService.js';
import UserTypes from '../../../modules/user/infrastructure/di/types.js';
import { requireCode } from '../../../modules/code/domain/Session.js';
import Types from '../../../core/infrastructure/di/types.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';

export type Selection = { provider: string; model: string; voice: string };
export type Choice = {
  provider: string;
  model: string;
  label: string;
  defaultVoice: string;
  textInput?: boolean;
  voices: Array<{ id: string; label: string }>;
};

export function supportsCall(model: VoiceModel) {
  if (!model.availability.configured || !model.voices.length) return false;
  if (model.runtime === 'realtime')
    return ['openai', 'azure', 'xai', 'google', 'vertex'].includes(model.provider);
  // Code streams mono PCM through a paired device. A WebRTC-only deployment
  // cannot be silently downgraded. Audio-only models have no caller transcript.
  const transport = model.appTransports;
  return (
    ['openai', 'azure', 'google', 'meta'].includes(model.provider) &&
    model.audio.sampleRate === 24000 &&
    model.audio.encoding === 'pcm16le' &&
    model.audio.channels === 1 &&
    model.capabilities.delegatedWork &&
    (model.capabilities.delegationModes?.includes('client') ?? true) &&
    (!transport ||
      (transport.supported.includes('websocket') &&
        (transport.preferred === 'websocket' || transport.websocketFallbackEnabled)))
  );
}

export function speechServices() {
  const container = getActiveContainer();
  return {
    config: container.get<ConfigService>(Types.ConfigService),
    catalog: container.get<VoiceModelCatalogService>(Types.VoiceModelCatalogService),
    factory: container.get<SpeechProviderFactory>(Types.SpeechProviderFactory),
    voices: container.get<VoiceService>(Types.VoiceService),
    users: container.get<UserService>(UserTypes.UserService),
    speech: container.get<SpeechAppService>(Types.SpeechAppService),
    inspector: container.get<SpeechAudioInspector>(Types.SpeechAudioInspector),
  };
}

export function callOptions(models: VoiceModel[]): Choice[] {
  return models.filter(supportsCall).map((model) => ({
    provider: model.provider,
    model: model.id,
    label:
      model.id === 'google:gemini-live-duplex-1'
        ? model.displayName + ' · Speak first, then confirm'
        : model.displayName,
    textInput: model.runtime === 'realtime',
    voices: model.voices.map(({ id, displayName }) => ({ id, label: displayName || id })),
    defaultVoice: model.defaultVoice,
  }));
}

export async function catalog(owner: string, providers?: string[]) {
  const services = speechServices();
  const account = await services.users.findByUserId(owner);
  const { platforms } = await services.voices.listVoices(owner, providers);
  const tts: Choice[] = [];
  for (const model of services.factory.listTextToSpeechModels()) {
    const platform = platforms.find((item) => item.name === model.provider);
    // The domain speech service resolves owned voices by name. Keep external
    // account metadata, voice clone identifiers and key material out of Code.
    const voices = Array.from(new Set(platform?.voices.map((item) => item.name).filter(Boolean)));
    if (voices.length) {
      tts.push({
        provider: model.provider,
        model: model.id,
        label: model.displayName,
        defaultVoice: voices[0],
        voices: voices.map((name) => ({ id: name, label: name })),
      });
    }
  }
  return {
    account: account?.name?.trim() || account?.email,
    tts,
    calls: callOptions(services.catalog.list()),
  };
}

export function permittedProvider(list: string[] | undefined, provider: string) {
  return list === undefined || (Array.isArray(list) && list.includes(provider));
}

export function validateChoice(options: Choice[], input: Selection) {
  const model = options.find((item) => item.provider === input.provider && item.model === input.model);
  requireCode(
    model?.voices.some((voice) => voice.id === input.voice),
    'Choose an available model and voice in Settings.',
    400,
  );
}

/** Split long answers on sentence or word boundaries without dividing surrogate pairs. */
export function speechParts(value: string) {
  const chunks: string[] = [];
  const text = value
    .replace(/^```[^\r\n]*$/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .trim();
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + 1400, text.length);
    if (end < text.length) {
      const prefix = text.slice(offset, end);
      const boundary = Math.max(prefix.lastIndexOf('. '), prefix.lastIndexOf('\n'));
      const at = boundary > 700 ? boundary : prefix.lastIndexOf(' ');
      if (at > 700) end = offset + at + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    const part = text.slice(offset, end).trim();
    if (part) chunks.push(part);
    offset = end;
  }
  return chunks;
}

export async function synthesize(owner: string, text: string, input: Selection, signal: AbortSignal) {
  const { speech, inspector } = speechServices();
  const args = [
    text,
    owner,
    input.voice,
    input.provider,
    input.model,
    undefined,
    { abortSignal: signal },
  ] as const;
  const bytes = speech.synthesizeResult
    ? (await speech.synthesizeResult(...args)).audio
    : await speech.synthesize(...args);
  const result = await inspector.inspect(bytes);
  return { audio: result.audio.toString('base64'), mimeType: result.mimeType };
}
