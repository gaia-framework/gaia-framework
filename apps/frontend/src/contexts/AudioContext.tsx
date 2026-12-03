import React from 'react';
import type { ReactNode } from 'react';

export const DEFAULT_VOLUME = 0.5;

interface AudioContextValue {
  volume: number;
  setVolume: (value: number) => void;
  isPlaying: boolean;
  handleAudioPlay: () => void;
  handleAudioEnd: () => void;
  volumeRef: React.RefObject<number>;
}

export interface AudioProviderProps {
  children: ReactNode;
}

export const AudioContext = React.createContext<AudioContextValue | undefined>(undefined);