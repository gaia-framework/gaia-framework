import type { ReactNode } from 'react';
import { Button } from 'react-bootstrap';
import MicIcon from '@mui/icons-material/Mic';
import MicOffIcon from '@mui/icons-material/MicOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import { VoiceCompanion } from './VoiceCompanion';
import './LiveVoiceControls.css';

type Media = Pick<ReturnType<typeof useLiveVoiceProtocol>, 'microphoneMuted' | 'outputMuted'
  | 'setMicrophoneMuted' | 'setOutputMuted' | 'sessionId' | 'decideCompanion' | 'presence'>;

interface Props {
  live: Media;
  compact: boolean;
  ready: boolean;
  children?: ReactNode;
}

export function VoiceAudioButtons({ live, ready, compact }: Pick<Props, 'compact' | 'ready'> & {
  live: Pick<Media, 'microphoneMuted' | 'outputMuted' | 'setMicrophoneMuted' | 'setOutputMuted'>;
}) {
  const micLabel = live.microphoneMuted ? 'Unmute microphone' : 'Mute microphone';
  const outputLabel = live.outputMuted ? 'Unmute speaker' : 'Mute speaker';
  const Mic = live.microphoneMuted ? MicOffIcon : MicIcon;
  const Speaker = live.outputMuted ? VolumeOffIcon : VolumeUpIcon;

  return <>
    <Button size="sm" variant="outline-secondary" disabled={!ready} aria-pressed={live.microphoneMuted}
      aria-label={micLabel} title={micLabel} onClick={() => live.setMicrophoneMuted(!live.microphoneMuted)}>
      {compact ? <Mic fontSize="small" /> : micLabel}
    </Button>
    <Button size="sm" variant="outline-secondary" disabled={!ready} aria-pressed={live.outputMuted}
      aria-label={outputLabel} title={outputLabel} onClick={() => live.setOutputMuted(!live.outputMuted)}>
      {compact ? <Speaker fontSize="small" /> : outputLabel}
    </Button>
  </>;
}

export function VoiceMediaRow({ live, ready, compact, children }: Readonly<Props>) {
  return <div className="voice-call-inline-controls voice-call-media-controls">
    <VoiceAudioButtons live={live} ready={ready} compact={compact} />
    {live.sessionId && <VoiceCompanion key={live.sessionId} ready={ready} decide={live.decideCompanion} presence={live.presence} />}
    {children}
  </div>;
}
