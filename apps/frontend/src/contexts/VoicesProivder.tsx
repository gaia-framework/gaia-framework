import { VoicesContext } from './VoicesContext';
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useServices } from '../hooks/useServices';
import logger from '../utils/logger';
import type { VoiceWithPlatform, TextToSpeechModelInfo } from '@gaia-framework/browser-sdk';
import { SettingsContext } from './SettingsContext';

interface VoicesProviderProps {
  children: React.ReactNode;
}

export const VoicesProvider: React.FC<VoicesProviderProps> = ({ children }) => {
  const [currentVoice, setCurrentVoice] = useState<VoiceWithPlatform | null>(null);
  const [loadingVoices, setLoadingVoices] = useState(true);
  const [voices, setVoices] = useState<VoiceWithPlatform[]>([]);
  const [modelCatalog, setModelCatalog] = useState<TextToSpeechModelInfo[]>([]);
  const settingsContext = useContext(SettingsContext);
  const settingsRef = useRef(settingsContext?.settings);
  settingsRef.current = settingsContext?.settings;

  const { voiceService, modelService } = useServices();
  useEffect(() => {
    let active = true;
    modelService
      ?.fetchSpeechModels()
      .then((models) => {
        if (active) setModelCatalog(models.filter((model) => model.type === 'text_to_speech'));
      })
      .catch(() => {
        if (active) setModelCatalog([]);
      });
    return () => {
      active = false;
    };
  }, [modelService]);

  const speechModels = useMemo(
    () => modelCatalog.filter((model) => model.provider === currentVoice?.platform),
    [modelCatalog, currentVoice?.platform],
  );
  const preferred = settingsContext?.settings.ttsModelsByProvider?.[currentVoice?.platform ?? ''];
  const selectedSpeechModel = speechModels.find(
    (model) => model.id === preferred || model.providerModel === preferred,
  )?.id;
  const setSpeechModel = useCallback(
    (model: string) => {
      if (!currentVoice || (model && !speechModels.some((item) => item.id === model))) return;
      settingsContext?.setSettings((previous) => ({
        ...previous,
        ttsModelsByProvider: {
          ...previous.ttsModelsByProvider,
          [currentVoice.platform]: model,
        },
      }));
    },
    [currentVoice, speechModels, settingsContext],
  );

  const requestVersion = useRef(0);
  const refreshVoices = useCallback(async () => {
    const version = ++requestVersion.current;
    const voicesByPlatform = await voiceService.listVoices();
    const allVoices = voicesByPlatform.platforms.flatMap((platform) =>
      platform.voices.map((voice) => ({ ...voice, platform: platform.name })),
    );

    if (version !== requestVersion.current) return allVoices;

    setVoices(allVoices);
    setCurrentVoice(
      (previous) =>
        previous ??
        allVoices.find(
          (voice) =>
            voice.name === settingsRef.current?.currentVoice &&
            voice.platform === settingsRef.current?.currentVoicePlatform,
        ) ??
        allVoices[0] ??
        null,
    );

    return allVoices;
  }, [voiceService]);

  useEffect(() => {
    let active = true;
    setLoadingVoices(true);
    void refreshVoices()
      .catch(() => logger.error('Could not refresh speech voices.'))
      .finally(() => {
        if (active) setLoadingVoices(false);
      });

    return () => {
      active = false;
      requestVersion.current += 1;
    };
  }, [refreshVoices]);

  const value = useMemo(
    () => ({
      currentVoice,
      setCurrentVoice,
      voices,
      refreshVoices,
      loadingVoices,
      speechModels,
      selectedSpeechModel,
      setSpeechModel,
    }),
    [currentVoice, voices, loadingVoices, refreshVoices, speechModels, selectedSpeechModel, setSpeechModel],
  );
  return <VoicesContext.Provider value={value}>{children}</VoicesContext.Provider>;
};
