import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useAudioSession } from './audio/useAudioSession';
import { useWebSocket } from './useWebSocket';
import logger from '../utils/logger';

interface RealtimeTranslationConfigureMessage {
  type: 'realtime.translation.configure';
  payload: {
    targetLanguage: string;
    model?: string;
    noiseReductionEnabled?: boolean;
  };
}

interface UseRealtimeTranslationProps {
  backendUrl: string;
  platform?: string;
  targetLanguage: string;
  model?: string;
  noiseReductionEnabled?: boolean;
  playTranslatedAudio?: boolean;
}

type TranscriptUpdate =
  | { type: 'delta'; text: string }
  | { type: 'done'; text?: string }
  | { type: 'clear' };

const emptySegment = { completed: '', partial: '' };

function transcriptReducer(state: typeof emptySegment, update: TranscriptUpdate): typeof emptySegment {
  if (update.type === 'clear') return emptySegment;
  if (update.type === 'delta') return { ...state, partial: state.partial + update.text };

  const final = update.text || state.partial;
  return { completed: [state.completed, final].filter(Boolean).join('\n'), partial: '' };
}

export function useRealtimeTranslation({
  backendUrl,
  platform = 'openai',
  targetLanguage,
  model,
  noiseReductionEnabled,
  playTranslatedAudio = true,
}: UseRealtimeTranslationProps) {
  const [connectionStatus, setConnectionStatus] = useState('Disconnected');
  const [sessionError, setSessionError] = useState('');
  const [source, updateSource] = useReducer(transcriptReducer, emptySegment);
  const [translation, updateTranslation] = useReducer(transcriptReducer, emptySegment);
  const [transcriptLanguage, setTranscriptLanguage] = useState(targetLanguage);
  const [events, setEvents] = useState<string[]>([]);
  const sendJsonMessageRef = useRef<(payload: unknown) => void>(() => undefined);
  const sendBinaryMessageRef = useRef<(payload: Uint8Array) => void>(() => undefined);
  const closeSocketRef = useRef<() => void>(() => undefined);
  const mountedRef = useRef(true);
  const sessionPhase = useRef<'idle' | 'connecting' | 'capturing'>('idle');
  const sessionGeneration = useRef(0);
  const playbackEnabledRef = useRef(playTranslatedAudio);

  const appendEvent = useCallback((message: string) => {
    setEvents(prev => {
      const next = [...prev, message];
      return next.length > 40 ? next.slice(-40) : next;
    });
  }, []);

  const { startRecording, stopRecording, playAudioFromBase64, clearPlayer } = useAudioSession({
    onAudioChunk: (pcm16Array) => {
      sendBinaryMessageRef.current(pcm16Array);
    },
    onCaptureError: error => {
      if (sessionPhase.current === 'capturing') failSession(error.message);
    },
  });

  useEffect(() => {
    playbackEnabledRef.current = playTranslatedAudio;
    if (!playTranslatedAudio) {
      clearPlayer();
    }
  }, [clearPlayer, playTranslatedAudio]);

  const buildConfigureMessage = useCallback((): RealtimeTranslationConfigureMessage => {
    return {
      type: 'realtime.translation.configure',
      payload: {
        targetLanguage,
        ...(model ? { model } : {}),
        ...(typeof noiseReductionEnabled === 'boolean' ? { noiseReductionEnabled } : {}),
      },
    };
  }, [model, noiseReductionEnabled, targetLanguage]);

  const failSession = useCallback((message: string) => {
    sessionPhase.current = 'idle';
    closeSocketRef.current();
    stopRecording();
    clearPlayer();
    setConnectionStatus('Error');
    setSessionError(message);
    appendEvent(message);
  }, [appendEvent, clearPlayer, stopRecording]);

  const handleTextMessage = useCallback((data: string) => {
    if (!mountedRef.current || sessionPhase.current === 'idle') return;
    let jsonData: any;
    try {
      jsonData = JSON.parse(data);
    } catch (error) {
      logger.error('Realtime translation JSON parse error:', error);
      appendEvent('Received invalid websocket JSON.');
      return;
    }

    switch (jsonData.type) {
      case 'realtime.translation.configured': {
        if (sessionPhase.current !== 'connecting') break;
        sessionPhase.current = 'capturing';
        const generation = sessionGeneration.current;
        appendEvent(`Configured for ${jsonData.data?.targetLanguage ?? targetLanguage}.`);
        void startRecording().then(started => {
          if (generation !== sessionGeneration.current) return;
          if (!mountedRef.current || sessionPhase.current === 'idle') {
            stopRecording();
          } else if (started === false) {
            failSession('Could not start the microphone. Check microphone access and try again.');
          } else {
            setConnectionStatus('Ready');
          }
        });
        break;
      }

      case 'session.created':
        appendEvent('Provider session created.');
        break;

      case 'session.updated':
        appendEvent('Provider session updated.');
        break;

      case 'realtime.translation.input_transcript.delta':
      case 'session.input_transcript.delta':
        if (jsonData.delta) {
          updateSource({ type: 'delta', text: jsonData.delta });
        }
        break;

      case 'realtime.translation.input_transcript.done':
      case 'session.input_transcript.done':
        updateSource({ type: 'done', text: jsonData.transcript });
        appendEvent('Source transcript segment completed.');
        break;

      case 'realtime.translation.output_transcript.delta':
      case 'session.output_transcript.delta':
        if (jsonData.delta) {
          updateTranslation({ type: 'delta', text: jsonData.delta });
        }
        break;

      case 'realtime.translation.output_transcript.done':
      case 'session.output_transcript.done':
        updateTranslation({ type: 'done', text: jsonData.transcript });
        appendEvent('Translated transcript segment completed.');
        break;

      case 'realtime.translation.output_audio.delta':
      case 'session.output_audio.delta':
        if (jsonData.delta && playbackEnabledRef.current) {
          void playAudioFromBase64(jsonData.delta);
        }
        break;

      case 'realtime.translation.output_audio.done':
      case 'session.output_audio.done':
        appendEvent('Translated audio segment completed.');
        break;

      case 'realtime.translation.unhandled_provider_event':
        appendEvent(jsonData.providerEventType ?? 'Provider event');
        break;

      case 'error': {
        const message = typeof jsonData.data === 'string' ? jsonData.data : jsonData.data?.message;
        failSession(typeof message === 'string' ? message : 'Realtime translation error.');
        break;
      }

      default:
        if (typeof jsonData.type === 'string') {
          appendEvent(jsonData.type);
        }
        break;
    }
  }, [appendEvent, failSession, playAudioFromBase64, startRecording, stopRecording, targetLanguage]);

  const handleBinaryMessage = useCallback((data: ArrayBuffer) => {
    appendEvent(`Received binary data (${data.byteLength} bytes).`);
  }, [appendEvent]);

  const onOpen = useCallback(() => {
    if (!mountedRef.current || sessionPhase.current === 'idle') return;
    setConnectionStatus('Configuring');
    setTranscriptLanguage(targetLanguage);
    clearPlayer();
    updateSource({ type: 'clear' });
    updateTranslation({ type: 'clear' });
    const configureMessage = buildConfigureMessage();
    sendJsonMessageRef.current(configureMessage);
    appendEvent(`Sent ${configureMessage.type}.`);
  }, [appendEvent, buildConfigureMessage, clearPlayer, targetLanguage]);

  const onClose = useCallback((reason: string) => {
    sessionPhase.current = 'idle';
    stopRecording();
    clearPlayer();
    setConnectionStatus('Disconnected');
    appendEvent(`WebSocket closed: ${reason}`);
  }, [appendEvent, clearPlayer, stopRecording]);

  const onError = useCallback((error: { message: string }) => {
    failSession(`WebSocket error: ${error.message}`);
  }, [failSession]);

  const { connect, close, sendJsonMessage, sendBinaryMessage } = useWebSocket({
    backendUrl,
    platform,
    onOpen,
    onClose,
    onTextMessage: handleTextMessage,
    onBinaryMessage: handleBinaryMessage,
    onError,
  });

  useEffect(() => {
    closeSocketRef.current = close;
    sendJsonMessageRef.current = sendJsonMessage;
    sendBinaryMessageRef.current = sendBinaryMessage;
  }, [close, sendBinaryMessage, sendJsonMessage]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionPhase.current = 'idle';
      close();
      stopRecording();
      clearPlayer();
    };
  }, [close, stopRecording, clearPlayer]);

  const startSession = useCallback(() => {
    if (sessionPhase.current !== 'idle') return;
    sessionGeneration.current++;
    sessionPhase.current = 'connecting';
    setSessionError('');
    setConnectionStatus('Connecting');
    connect();
  }, [connect]);

  const endSession = useCallback(() => {
    sessionPhase.current = 'idle';
    close();
    stopRecording();
    clearPlayer();
    setConnectionStatus('Disconnected');
  }, [clearPlayer, close, stopRecording]);

  const clearTranscripts = useCallback(() => {
    updateSource({ type: 'clear' });
    updateTranslation({ type: 'clear' });
  }, []);

  return {
    connectionStatus,
    sessionError,
    transcriptLanguage,
    sourceTranscript: [source.completed, source.partial].filter(Boolean).join('\n'),
    translatedTranscript: [translation.completed, translation.partial].filter(Boolean).join('\n'),
    events,
    startSession,
    endSession,
    clearTranscripts,
  };
}
