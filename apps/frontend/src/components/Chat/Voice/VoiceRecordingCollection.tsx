import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import type { VoiceRecordingSegment } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useVoiceRecordingPlayback } from '../../../hooks/audio/useVoiceRecordingPlayback';

type Kind = 'assistant' | 'full_call';
type SavePicker = (options: { suggestedName: string; types: Array<{ description: string; accept: Record<string, string[]> }> }) =>
  Promise<{ createWritable(): Promise<WritableStream<Uint8Array>> }>;

/** One fresh media URL at a time; intervals with recording disabled remain omitted. */
export function VoiceRecordingCollection({ sessionId, kind, segments, active }: Readonly<{
  sessionId: string; kind: Kind; segments: VoiceRecordingSegment[]; active: boolean;
}>) {
  const { realtimeService } = useServices();
  const playback = useVoiceRecordingPlayback(sessionId, undefined, active);
  const download = useRef<AbortController | undefined>(undefined);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const label = kind === 'full_call' ? 'Full call' : 'GAIA audio';
  const available = segments.filter(segment => segment.kind === kind && segment.mediaId
    && (segment.status === 'available' || segment.status === 'partial'));
  useEffect(() => () => download.current?.abort(), [sessionId, kind]);
  const save = async () => {
    const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    if (!picker) { setError('Streaming export requires a browser with Save File support, such as Chrome or Edge.'); return; }
    const controller = new AbortController(); download.current = controller; setExporting(true); setError(undefined);
    try {
      const file = await picker({ suggestedName: `gaia-voice-${kind}.zip`, types: [{ description: 'GAIA recording archive', accept: { 'application/zip': ['.zip'] } }] });
      controller.signal.throwIfAborted();
      const stream = await file.createWritable();
      await realtimeService.exportRecordings(sessionId, kind, stream, controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted && !(failure instanceof DOMException && failure.name === 'AbortError')) setError('Export failed. Retry to create a complete archive.');
    } finally { if (download.current === controller) { download.current = undefined; setExporting(false); } }
  };
  if (!available.length) return null;
  return <div className="voice-recording-segment voice-recording-collection">
    <strong>{label}</strong>
    <div className="voice-recording-actions">
      <Button size="sm" variant="outline-secondary" disabled={active} onClick={() => playback.playing || playback.loading ? playback.stop() : void playback.play(available)}>{playback.loading ? 'Cancel audio loading' : playback.playing ? 'Stop playlist' : `Play all ${label.toLowerCase()}`}</Button>
      <Button size="sm" variant="outline-secondary" disabled={exporting} onClick={() => void save()}>Export {label.toLowerCase()}</Button>
      {exporting && <Button size="sm" variant="link" onClick={() => download.current?.abort()}>Cancel export</Button>}
    </div>
    {(error || playback.error) && <div role="alert">{error || playback.error}</div>}
    <audio ref={playback.audio} controls={playback.playing} preload="none" aria-label={`${label} playlist`}
      onEnded={playback.next} onError={playback.failed} />
  </div>;
}
