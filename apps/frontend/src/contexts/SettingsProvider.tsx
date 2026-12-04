import React, { useState, useEffect } from "react";
import type { Settings } from "../types";
import { SettingsContext } from "./SettingsContext";

function parseSavedSettings(savedSettings: string): Partial<Settings> {
  try {
    const parsedSettings: unknown = JSON.parse(savedSettings);

    if (typeof parsedSettings !== 'object' || parsedSettings === null || Array.isArray(parsedSettings)) {
      return {};
    }

    const settings = { ...parsedSettings } as Record<string, unknown>;
    delete settings.selectedModel;
    delete settings.instructions;
    if (settings.realtimeCallDisplayMode !== 'modal' && settings.realtimeCallDisplayMode !== 'inline') {
      delete settings.realtimeCallDisplayMode;
    }
    return settings as Partial<Settings>;
  } catch {
    return {};
  }
}

export const SettingsProvider: React.FC<{ children: React.ReactNode; }> = ({ children }) => {
  const SETTINGS_STORAGE_KEY = 'userSettings';
  const defaultSettings: Settings = {
    theme: 'dark',
    currentVoice: '',
    currentVoicePlatform: '',
    enabledTools: {},
    streamingEnabled: false,
    showIntermediateMessages: false,
    showReasoningText: true,
    showToolInvocations: true,
    showRunStatusAndDuration: true,
    realtimeUseCustomInstructions: false,
    realtimeUseSelectedTools: false,
    realtimeProvider: '',
    realtimeVoice: '',
    realtimeCallDisplayMode: 'inline',
  };

  const [settings, setSettings] = useState<Settings>(() => {
    const savedSettings = localStorage.getItem(SETTINGS_STORAGE_KEY);

    if (!savedSettings) {
      return defaultSettings;
    }

    return {
      ...defaultSettings,
      ...parseSavedSettings(savedSettings),
    };
  });

  useEffect(() => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  }, [settings]);

  return (
    <SettingsContext.Provider value={{ settings, setSettings }}>
      {children}
    </SettingsContext.Provider>
  );
};
