import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { LiveTranscriptionCommand, LiveTranscriptionConfiguration, LiveTranscriptionEvent } from '@gaia-framework/browser-sdk';
import { AuthContext } from '../contexts/AuthContext';
import { getWebSocketRouteUrl } from '../utils/websocketUtils';
import { captureTranscriptionAudio, decodeTranscriptionAudio, replayTranscriptionAudio } from '../utils/TranscriptionAudio';
import { TranscriptionInputLevel, transcriptionFailureMessage } from '../utils/TranscriptionInputLevel';

export interface TranscriptItem {
  id: string;
  previous?: string | null;
  text: string;
  final: boolean;
  speaker?: string;
  startSeconds?: number;
  endSeconds?: number
}

export function reconcileTranscript(items: TranscriptItem[], event: LiveTranscriptionEvent): TranscriptItem[] {
  if (!('itemId' in event))
    return items;

  const current = items.find(item => item.id === event.itemId);
  const next: TranscriptItem = {
    ...(current ?? {}),
    ...(event.type === 'transcription.final'
      && { speaker: event.speaker, startSeconds: event.startSeconds, endSeconds: event.endSeconds }),
    id: event.itemId,
    previous: event.previousItemId === undefined ? current?.previous : event.previousItemId,
    text: 'text' in event ? (current?.final && event.type === 'transcription.partial' ? current.text : event.text) : current?.text ?? '',
    final: current?.final || event.type === 'transcription.final',
  };
  const result = current ? items.map(item => item.id === next.id ? next : item) : [...items, next];
  const ordered: TranscriptItem[] = [];
  const remaining = [...result];

  while (remaining.length) {
    const index = remaining.findIndex(item => !item.previous || ordered.some(prior => prior.id === item.previous)
      || !result.some(prior => prior.id === item.previous));
    ordered.push(remaining.splice(index < 0 ? 0 : index, 1)[0]);
  }

  return ordered;
}

export function useLiveTranscription() {
  const authorizeSocket = useContext(AuthContext)?.authorizeSocket;
  const authorization = useRef<{ consume(data: string): boolean; dispose(): void } | undefined>(undefined);
  const [status, setStatus] = useState('Disconnected');
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [latency, setLatency] = useState<number>();
  const [input, setInput] = useState({ level: 0, samples: 0, hasSignal: false });
  const inputStats = useRef(new TranscriptionInputLevel());
  const receivedText = useRef(false);
  const lastMeterUpdate = useRef(0);
  const socket = useRef<WebSocket | null>(null);
  const capture = useRef<{ stop: () => Promise<void> } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const generation = useRef(0);
  const startTime = useRef(0);
  const sequence = useRef(0);
  const sourceDone = useRef(false);

  const cleanup = useCallback(() => {
    authorization.current?.dispose();
    authorization.current = undefined;
    controller.current?.abort();
    capture.current = null;
    clearInterval(timer.current);
    socket.current?.close();
    socket.current = null;
  }, []);
  useEffect(() => () => {
    generation.current++;
    cleanup();
  }, [cleanup]);

  const send = useCallback((command: LiveTranscriptionCommand) => {
    if (socket.current?.readyState !== WebSocket.OPEN)
      throw new Error('Transcription connection is not open.');

    socket.current.send(JSON.stringify(command));
  }, []);
  const fail = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : 'Transcription failed.');
    setStatus('Error');
    cleanup();
  }, [cleanup]);
  const sendAudio = useCallback((chunk: Uint8Array) => {
    const ws = socket.current;

    if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 524_288)
      throw new Error('Audio connection cannot keep up.');

    ws.send(new Uint8Array(chunk));
    inputStats.current.observe(chunk);

    if (performance.now() - lastMeterUpdate.current >= 100) {
      lastMeterUpdate.current = performance.now();
      setInput({ ...inputStats.current });
    }
  }, []);

  const stop = useCallback(async () => {
    try {
      setStatus('Finalizing');
      sourceDone.current = true;

      await capture.current?.stop();

      capture.current = null;
      setInput({ ...inputStats.current });
      controller.current?.abort();
      send({ type: 'transcription.stop' });
    } catch (cause) {
      fail(cause);
    }
  }, [send, fail]);

  const start = useCallback(async (config: LiveTranscriptionConfiguration, file?: File) => {
    cleanup();
    const current = ++generation.current;
    inputStats.current = new TranscriptionInputLevel();
    receivedText.current = false;
    lastMeterUpdate.current = 0;
    setInput({ level: 0, samples: 0, hasSignal: false });
    setItems([]);
    setEvents([]);
    setError('');
    setLatency(undefined);
    setElapsed(0);
    setStatus('Connecting');
    sequence.current = 0;
    sourceDone.current = false;
    const abort = new AbortController();
    controller.current = abort;

    try {
      const replay = file ? await decodeTranscriptionAudio(file) : undefined;

      if (abort.signal.aborted)
        return;

      const url = new URL(getWebSocketRouteUrl('realtime/transcriptions'));

      if (authorizeSocket)
        url.searchParams.set('authRenewal', '1');

      const ws = new WebSocket(url.toString());
      const authority = authorizeSocket?.(ws);
      authorization.current = authority;
      socket.current = ws;
      startTime.current = performance.now();
      timer.current = setInterval(() => setElapsed(Math.floor((performance.now() - startTime.current) / 1000)), 1000);
      ws.onopen = () => {
        if (current === generation.current)
          send({ type: 'transcription.configure', config });
      };
      ws.onerror = () => {
        if (current === generation.current)
          fail(new Error('Could not connect to live transcription.'));
      };
      ws.onclose = () => {
        authority?.dispose();

        if (current !== generation.current)
          return;

        cleanup();
        setStatus(previous => ['Completed', 'Cancelled', 'Error'].includes(previous) ? previous : 'Disconnected (output incomplete)');
      };
      ws.onmessage = async message => {
        if (current !== generation.current)
          return;
        if (typeof message.data === 'string' && authority?.consume(message.data))
          return;

        try {
          const event = JSON.parse(message.data) as LiveTranscriptionEvent;

          if (!event.type?.startsWith('transcription.') || event.sequence <= sequence.current)
            return;

          sequence.current = event.sequence;
          setEvents(previous => [...previous, `${((performance.now() - startTime.current) / 1000).toFixed(1)}s ${event.type}`].slice(-40));

          if (event.type === 'transcription.failure') {
            setInput({ ...inputStats.current });
            fail(new Error(`${transcriptionFailureMessage(event.code, event.message, inputStats.current, receivedText.current)} (${event.code})`));

            return;
          }
          if (event.type === 'transcription.stopped') {
            setStatus(event.complete ? 'Completed' : 'Cancelled');
            cleanup();

            return;
          }
          if ('text' in event && event.text) {
            receivedText.current = true;
            setLatency(previous => previous ?? Math.round(performance.now() - startTime.current));
          }

          setItems(previous => reconcileTranscript(previous, event));

          if (event.type === 'transcription.configured') {
            setStatus('Listening');

            if (replay) {
              await replayTranscriptionAudio(replay, sendAudio, abort.signal);

              if (!abort.signal.aborted && !sourceDone.current) {
                sourceDone.current = true;
                setStatus('Finalizing');
                send({ type: 'transcription.stop' });
              }
            } else
              capture.current = await captureTranscriptionAudio(sendAudio, abort.signal, fail);
          }
        } catch (cause) {
          if (!abort.signal.aborted)
            fail(cause);
        }
      };
    } catch (cause) {
      if (current === generation.current && !abort.signal.aborted)
        fail(cause);
    }
  }, [cleanup, fail, send, sendAudio, authorizeSocket]);

  const cancel = useCallback(() => {
    try {
      send({ type: 'transcription.cancel' });
    } catch { /* Already disconnected. */ }

    generation.current++;
    cleanup();
    setStatus('Cancelled');
  }, [send, cleanup]);

  return {
    status,
    items,
    events,
    error,
    elapsed,
    latency,
    input,
    start,
    stop,
    cancel,
    commit: () => {
      try {
        send({ type: 'transcription.commit' });
      } catch (cause) {
        fail(cause);
      }
    },
    clear: () => {
      setItems([]);
      setEvents([]);
      setError('');
      setStatus('Disconnected');
      setElapsed(0);
      setLatency(undefined);
      inputStats.current = new TranscriptionInputLevel();
      receivedText.current = false;
      setInput({ level: 0, samples: 0, hasSignal: false });
    },
    active: ['Connecting', 'Listening', 'Finalizing'].includes(status),
  };
}
