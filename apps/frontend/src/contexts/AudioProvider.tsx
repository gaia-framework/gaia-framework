import React, { useState, useRef } from "react";
import { DEFAULT_VOLUME, AudioContext, type AudioProviderProps } from "./AudioContext";

const normalizeVolume = (value: unknown): number => typeof value === 'number' && Number.isFinite(value)
  ? Math.min(1, Math.max(0, value)) : DEFAULT_VOLUME;

const readSavedVolume = (): number => {
  try {
    return normalizeVolume(JSON.parse(localStorage.getItem('volume') ?? 'null'));
  } catch {
    return DEFAULT_VOLUME;
  }
};

export const AudioProvider: React.FC<AudioProviderProps> = ({ children }) => {
  const [volume, setVolume] = useState<number>(readSavedVolume);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const volumeRef = useRef<number>(volume);

  const handleVolumeChange = (value: number) => {
    const nextVolume = normalizeVolume(value);
    setVolume(nextVolume);
    volumeRef.current = nextVolume;
    try {
      localStorage.setItem('volume', JSON.stringify(nextVolume));
    } catch {
      // Playback still works when this browser does not permit preference storage.
    }
  };

  const handleAudioPlay = () => {
    setIsPlaying(true);
  };

  const handleAudioEnd = () => {
    setIsPlaying(false);
  };

  return (
    <AudioContext.Provider value={{ volume, setVolume: handleVolumeChange, isPlaying, handleAudioPlay, handleAudioEnd, volumeRef }}>
      {children}
    </AudioContext.Provider>
  );
};
