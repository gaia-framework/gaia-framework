import { useState, useRef, useEffect, useCallback } from 'react';

export const useAudioRecorder = () => {
  const [isStarting, setIsStarting] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioURL, setAudioURL] = useState<string | null>(null);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [error, setError] = useState<string>();
  const recorder = useRef<MediaRecorder | null>(null);
  const interval = useRef<number | null>(null);
  const generation = useRef(0);
  const starting = useRef(false);

  const clearTimer = useCallback(() => {
    if (interval.current !== null) window.clearInterval(interval.current);
    interval.current = null;
  }, []);

  const startTimer = () => {
    clearTimer();
    interval.current = window.setInterval(() => setRecordingDuration((value) => value + 1), 1000);
  };

  const stopRecording = useCallback(() => {
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
    recorder.current?.stream.getTracks().forEach((track) => track.stop());
    clearTimer();
    setIsRecording(false);
    setIsPaused(false);
  }, [clearTimer]);

  const startRecording = async () => {
    if (starting.current || (recorder.current && recorder.current.state !== 'inactive')) return;

    starting.current = true;
    setIsStarting(true);
    const version = ++generation.current;
    setError(undefined);
    let stream: MediaStream | undefined;

    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (version !== generation.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const active = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.current = active;
      setAudioBlob(null);
      setAudioURL(null);
      setRecordingDuration(0);
      setIsPaused(false);
      active.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      active.onstop = () => {
        active.stream.getTracks().forEach((track) => track.stop());
        if (version !== generation.current) return;

        clearTimer();
        setIsRecording(false);
        const blob = new Blob(chunks, { type: active.mimeType || chunks[0]?.type || 'audio/webm' });
        setAudioBlob(blob);
        setAudioURL(URL.createObjectURL(blob));
      };
      active.onerror = () => {
        stopRecording();
        setError('Recording failed. Please record again or upload an audio file.');
      };
      active.start(1000);
      setIsRecording(true);
      startTimer();
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      if (version === generation.current) {
        setIsRecording(false);
        setError('Microphone unavailable. Check browser permission or upload an audio file.');
      }
    } finally {
      if (version === generation.current) {
        starting.current = false;
        setIsStarting(false);
      }
    }
  };

  const pauseRecording = () => {
    recorder.current?.pause();
    setIsPaused(true);
    clearTimer();
  };

  const resumeRecording = () => {
    recorder.current?.resume();
    setIsPaused(false);
    startTimer();
  };

  useEffect(() => {
    if (recordingDuration >= 120 && recorder.current?.state !== 'inactive') stopRecording();
  }, [recordingDuration, stopRecording]);

  useEffect(
    () => () => {
      generation.current += 1;
      clearTimer();
      const active = recorder.current;
      if (active) {
        active.onstop = null;
        active.ondataavailable = null;
        active.onerror = null;
        if (active.state !== 'inactive') active.stop();
        active.stream.getTracks().forEach((track) => track.stop());
      }
    },
    [clearTimer],
  );

  useEffect(
    () => () => {
      if (audioURL) URL.revokeObjectURL(audioURL);
    },
    [audioURL],
  );

  return {
    isStarting,
    isRecording,
    isPaused,
    audioBlob,
    audioURL,
    recordingDuration,
    error,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
  };
};
