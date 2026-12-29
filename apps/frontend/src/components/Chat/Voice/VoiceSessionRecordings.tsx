import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import type { VoiceRecordingSegment } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { VoiceRecordingCollection } from './VoiceRecordingCollection';
import './LiveVoiceControls.css';

export function VoiceSessionRecordings({ sessionId, active = false }: Readonly<{ sessionId: string; active?: boolean }>) {
  const { realtimeService } = useServices();
  const [segments, setSegments] = useState<VoiceRecordingSegment[]>([]);
  const [error, setError] = useState<string>();
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  const refresh = useCallback(async () => {
    const response = await realtimeService.getRecordings(sessionId);
    if (currentSession.current !== sessionId) return [];
    setSegments(response.recordings); setError(undefined);
    return response.recordings;
  }, [realtimeService, sessionId]);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await realtimeService.getRecordings(sessionId);
        if (disposed) return;
        setSegments(response.recordings); setError(undefined);
        if (active || response.status === 'finalizing' || response.recordings.some(segment => segment.status === 'finalizing')) timer = setTimeout(poll, 3000);
      } catch { if (!disposed) setError('Recordings are temporarily unavailable.'); }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [realtimeService, sessionId, active]);
  return <section className="voice-recordings" aria-label="Saved call audio">
    {error && <div role="alert">{error}</div>}
    <Button size="sm" variant="outline-secondary" onClick={() => void refresh().catch(() => setError('Unable to refresh saved audio.'))}>Refresh recordings</Button>
    <VoiceRecordingCollection sessionId={sessionId} kind="full_call" segments={segments} active={active} />
    <VoiceRecordingCollection sessionId={sessionId} kind="assistant" segments={segments} active={active} />
    {segments.length > 0 && <small>Playback includes saved intervals. Downloads include the audio files and recording details.</small>}
    {segments.some(segment => segment.status === 'partial' || segment.status === 'failed' || segment.gaps.length > 0) &&
      <small role="status">Some audio may be missing. Recording details are included in the download.</small>}
    {!segments.length && <p>No saved audio yet. Recordings appear here as they become available.</p>}
    {active && <p>End the call to replay saved audio.</p>}
    <small>GAIA audio contains only the assistant’s voice. Full-call recordings include your microphone only while recording is on.</small>
  </section>;
}

