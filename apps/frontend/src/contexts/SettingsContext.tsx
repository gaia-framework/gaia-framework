import React, { createContext } from 'react';
import type { Settings } from '../types/types';

interface SettingsContextValue {
  settings: Settings;
  setSettings: React.Dispatch<React.SetStateAction<Settings>>;
}

export const SettingsContext = createContext<SettingsContextValue | undefined>(undefined);