import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceModel } from '@gaia-framework/browser-sdk';
import { useAssistant } from '../useAssistant';
import { useServices } from '../useServices';
import { useSettings } from '../useSettings';

function providerDefault(models: readonly VoiceModel[], provider: string | undefined, runtime: VoiceModel['runtime']) {
  const candidates = models.filter(model => model.provider === provider && model.runtime === runtime);
  return candidates.find(model => model.isDefault) ?? candidates[0];
}

function isOpenAILive(model: VoiceModel) {
  return model.provider === 'openai' && model.runtime === 'live';
}

function initialModel(models: readonly VoiceModel[], savedProvider?: string) {
  const saved = providerDefault(models, savedProvider, 'realtime');

  if (saved)
    return saved;

  const first = models.find(model => model.runtime === 'realtime') ?? models.find(model => model.runtime === 'live');

  if (first?.provider !== 'openai' && savedProvider !== 'openai')
    return first;

  const live = models.filter(isOpenAILive);

  // Earlier catalogs exposed both versions without marking a Live default.
  return live.find(model => model.isDefault)
    ?? live.find(model => model.id === 'openai:gpt-live-1.2' && model.isDefault === undefined)
    ?? first;
}

/** Catalog routing and voice validation shared by inline and standalone calls. */
export function useVoiceSelection() {
  const { currentAssistant, activeAssistantId } = useAssistant();
  const { realtimeService } = useServices();
  const { settings, setSettings } = useSettings();
  const [models, setModels] = useState<VoiceModel[]>([]);
  const [selection, setSelection] = useState<VoiceModel>();
  const [voiceId, setVoiceId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const request = useRef<AbortController | undefined>(undefined);
  const refresh = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const current = () => request.current === controller && !controller.signal.aborted;
    setLoading(true);
    void realtimeService.listModels(controller.signal).then(catalog => {
      if (current()) {
        setModels(catalog.models.filter(model => model.availability.configured));
        setError(undefined);
      }
    }).catch(() => {
      if (current())
        setError('Unable to load voice models.');
    })
      .finally(() => {
        if (current())
          setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [realtimeService]);
  useEffect(() => () => request.current?.abort(), []);
  const model = models.find(item => item.id === selection?.id)
    ?? (selection && providerDefault(models, selection.provider, selection.runtime))
    ?? models.find(item => isOpenAILive(item) && item.id === settings.openaiLivePreference?.modelId)
    ?? initialModel(models, settings.realtimeProvider);
  const savedVoice = model && model.id === settings.openaiLivePreference?.modelId
    ? settings.openaiLivePreference.voiceId
    : settings.realtimeVoice;
  const voice = model?.voices.find(item => item.id === (voiceId ?? savedVoice))
    ?? model?.voices.find(item => item.id === model.defaultVoice) ?? model?.voices[0];

  return {
    models,
    assistantId: activeAssistantId ?? undefined,
    defaultDelegationMode: activeAssistantId && !currentAssistant ? undefined : currentAssistant?.voiceDelegationMode ?? model?.defaultDelegationMode,
    model,
    voice,
    loading,
    error,
    refresh,
    selectModel(id: string) {
      const next = models.find(item => item.id === id);

      if (!next)
        return;

      setSelection(next);
      setVoiceId(next.defaultVoice);

      // Keep the legacy preference valid when an older client reads these settings.
      if (next.runtime === 'realtime')
        setSettings(previous => ({
          ...previous,
          realtimeProvider: next.provider,
          realtimeVoice: next.defaultVoice,
          openaiLivePreference: undefined,
        }));
      else if (isOpenAILive(next) || settings.openaiLivePreference)
        setSettings(previous => ({
          ...previous,
          openaiLivePreference: isOpenAILive(next) ? { modelId: next.id, voiceId: next.defaultVoice } : undefined,
        }));
    },
    selectVoice(id: string) {
      setVoiceId(id);

      if (model?.runtime === 'realtime')
        setSettings(previous => ({ ...previous, realtimeVoice: id }));
      else if (model && isOpenAILive(model))
        setSettings(previous => ({ ...previous, openaiLivePreference: { modelId: model.id, voiceId: id } }));
    },
  };
}
