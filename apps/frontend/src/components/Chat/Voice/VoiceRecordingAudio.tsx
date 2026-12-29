import { useCallback, useEffect, useRef } from 'react';
import type { VoiceRecordingSegment } from '@gaia-framework/browser-sdk';
import { voiceCallCoordinator } from '../../../services/voice/VoiceCallCoordinator';
import { notifyVoicePlaybackBlocked } from '../../../utils/voice/voicePlaybackNotice';

/** Individual recording playback shares ownership with playlists and live capture. */
export function VoiceRecordingAudio({ segment, active, refresh, error }: Readonly<{
  segment: VoiceRecordingSegment; active: boolean;
  refresh: () => Promise<VoiceRecordingSegment[]>; error: (message: string) => void;
}>) {
  const audio = useRef<HTMLAudioElement>(null);
  const owner = useRef({});
  const stop = useCallback(() => {
    audio.current?.pause();
    voiceCallCoordinator.stopRecording(owner.current);
  }, []);
  useEffect(() => {
    if (active) {
      stop();
    }
    return stop;
  }, [active, segment.id, stop]);
  if (!segment.media) return null;
  return <audio ref={audio} controls={!active} preload="none" src={segment.media.url}
    aria-label={`${segment.kind === 'assistant' ? 'GAIA audio' : 'Full call'} segment ${segment.index + 1}`}
    onPlay={() => {
      if (active || !voiceCallCoordinator.playRecording(owner.current, stop)) {
        stop(); notifyVoicePlaybackBlocked();
      }
    }}
    onPause={() => voiceCallCoordinator.stopRecording(owner.current)}
    onEnded={() => voiceCallCoordinator.stopRecording(owner.current)}
    onError={event => {
      const player = event.currentTarget;
      if (player.dataset.refreshed === segment.media?.url) return;
      player.dataset.refreshed = segment.media?.url;
      void refresh().then(items => {
        const url = items.find(item => item.id === segment.id)?.media?.url;
        if (player.isConnected && url && url !== player.src) { player.src = url; player.load(); }
      }).catch(() => { if (player.isConnected) error('Unable to refresh this recording.'); });
    }} />;
}
