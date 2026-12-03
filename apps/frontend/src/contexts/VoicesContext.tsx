import React from 'react';
import type { VoiceWithPlatform, TextToSpeechModelInfo } from '@gaia-framework/browser-sdk';

interface VoicesContextValue {
  voices: VoiceWithPlatform[];
  loadingVoices: boolean;
  refreshVoices?: () => Promise<VoiceWithPlatform[]>;
  currentVoice: VoiceWithPlatform | null;
  setCurrentVoice: React.Dispatch<React.SetStateAction<VoiceWithPlatform | null>>;
  speechModels?: TextToSpeechModelInfo[];
  selectedSpeechModel?: string;
  setSpeechModel?: (model: string) => void;
}

export const VoicesContext = React.createContext<VoicesContextValue | undefined>(undefined);
