import React, { useCallback, useState, useEffect, useRef } from "react";
import type { Settings } from "../types";
import { SettingsContext } from "./SettingsContext";
import { parseCompanionAccounts } from "../utils/companionPreferences";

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
    if (typeof settings.voiceCompanionStyle !== 'string' || !['calm', 'balanced', 'lively'].includes(settings.voiceCompanionStyle))
      delete settings.voiceCompanionStyle;
    if (typeof settings.voiceCompanionAutoFor !== 'string') delete settings.voiceCompanionAutoFor;
    if (typeof settings.voiceCompanionPersonalizeFor !== 'string') delete settings.voiceCompanionPersonalizeFor;
    if (typeof settings.voiceCompanionStill !== 'boolean') delete settings.voiceCompanionStill;
    settings.companionByUser = parseCompanionAccounts(settings.companionByUser);
    return settings as Partial<Settings>;
  } catch {
    return {};
  }
}

const SETTINGS_STORAGE_KEY = 'userSettings';

function readSettings(): Settings {
  const saved = localStorage.getItem(SETTINGS_STORAGE_KEY);
  return {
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
    voiceCompanionStyle: 'balanced',
    ...(saved && parseSavedSettings(saved)),
  };
}

// A sibling tab may change consent during a call. Keep the rest of this
// tab's presentation, including its voice and model selection, undisturbed.
function syncCompanion(local: Settings, saved: Settings): Settings {
  const { companionByUser, voiceCompanionAutoFor, voiceCompanionPersonalizeFor, voiceCompanionStill, voiceCompanionStyle } = saved;
  return { ...local, companionByUser, voiceCompanionAutoFor, voiceCompanionPersonalizeFor, voiceCompanionStill, voiceCompanionStyle };
}

export const SettingsProvider: React.FC<{ children: React.ReactNode; }> = ({ children }) => {
  const [settings, update] = useState(readSettings);
  const local = useRef(settings);
  // Rebase edits on the current browser copy, even when another tab's
  // storage event hasn't arrived yet. Never persist a stale render on effect.
  const setSettings = useCallback<React.Dispatch<React.SetStateAction<Settings>>>(change => {
    const saved = readSettings();
    const current = syncCompanion(local.current, saved);
    const next = typeof change === 'function' ? change(current)
      : change.companionByUser === local.current.companionByUser ? syncCompanion(change, saved) : change;
    // Only persist this edit. A tab with a different active voice must not
    // overwrite the other tab's saved selection on a companion change.
    const edited = new Set([...Object.keys(current), ...Object.keys(next)] as (keyof Settings)[]);
    for (const key of edited) {
      if (current[key] !== next[key]) Object.assign(saved, { [key]: next[key] });
    }
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
    local.current = next;
    update(next);
  }, []);

  useEffect(() => {
    const refresh = () => {
      local.current = syncCompanion(local.current, readSettings());
      update(local.current);
    };
    const storage = (event: StorageEvent) => {
      if ((event.key === SETTINGS_STORAGE_KEY || event.key === null) && (!event.storageArea || event.storageArea === localStorage))
        refresh();
    };
    window.addEventListener('storage', storage);
    window.addEventListener('pageshow', refresh);
    // Scrub legacy instructions once, without echoing remote settings events.
    const saved = readSettings();
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener('pageshow', refresh);
    };
  }, []);

  return (
    <SettingsContext.Provider value={{ settings, setSettings }}>
      {children}
    </SettingsContext.Provider>
  );
};
