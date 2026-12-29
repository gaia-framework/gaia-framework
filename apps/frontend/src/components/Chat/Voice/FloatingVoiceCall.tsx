import { useEffect, useState } from 'react';
import { Button } from 'react-bootstrap';
import CallEnd from '@mui/icons-material/CallEnd';
import Remove from '@mui/icons-material/Remove';
import VerticalAlignTop from '@mui/icons-material/VerticalAlignTop';
import PictureInPictureAlt from '@mui/icons-material/PictureInPictureAlt';
import OpenInFull from '@mui/icons-material/OpenInFull';
import type { VoiceCallView } from './ConversationVoiceCall';
import './FloatingVoiceCall.css';

export function MinimizeCall({ onClick }: Readonly<{ onClick: () => void }>) {
  return <Button type="button" size="sm" variant="outline-secondary" aria-label="Minimize voice call"
    title="Minimize voice call" onClick={onClick}>
    <Remove fontSize="small" />
  </Button>;
}

export function CallDuration({ startedAt }: Readonly<{ startedAt?: number }>) {
  const [seconds, setSeconds] = useState(() => startedAt === undefined ? 0 : Math.floor((performance.now() - startedAt) / 1000));
  useEffect(() => {
    if (startedAt === undefined) return;
    // Stay on the original call clock when the panel moves mid-second.
    let timer: number;
    const tick = () => {
      const elapsed = performance.now() - startedAt;
      setSeconds(Math.floor(elapsed / 1000));
      timer = window.setTimeout(tick, Math.ceil(1000 - elapsed % 1000));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [startedAt]);
  // Keep the final duration visible after disconnect. The setup screen has no elapsed time yet.
  if (startedAt === undefined && seconds === 0) return null;
  return <span className="voice-call-inline-duration">
    {startedAt === undefined && <span className="me-1">Last call</span>}
    {Math.floor(seconds / 60).toString().padStart(2, '0')}:{(seconds % 60).toString().padStart(2, '0')}
  </span>;
}

interface Props extends Pick<VoiceCallView, 'call' | 'controls'> {
  startedAt?: number;
  onRestore: () => void;
  onEnd: () => void;
}

export function FloatingVoiceCall({ call, startedAt, onRestore, onEnd, controls }: Readonly<Props>) {
  const { live, connectionStatus } = call;
  const [docked, setDocked] = useState(false);
  const move = docked ? 'Float call' : 'Dock below navigation';
  const Position = docked ? PictureInPictureAlt : VerticalAlignTop;
  const status = connectionStatus !== 'Ready' ? connectionStatus : live.microphoneMuted ? 'Mic muted' : 'Voice call';
  return <section className="voice-call-floating" data-docked={docked} aria-label="Minimized voice call">
    <div className="voice-call-floating-title">
      <button type="button" className="voice-call-restore" aria-label="Return to voice call"
        title="Return to voice call" onClick={onRestore}>
        <span role="status">{status}</span>
        <CallDuration startedAt={startedAt} />
        <OpenInFull fontSize="inherit" />
      </button>
      <button type="button" className="voice-call-position" aria-label={move} title={move}
        onClick={() => setDocked(value => !value)}>
        <Position fontSize="inherit" />
      </button>
    </div>
    {live.recording && <span className="voice-call-rec" role="status">
      {live.recordingStatus === 'partial' ? 'Recording · partial' : 'Recording'}
    </span>}
    {controls}
    <button type="button" className="voice-call-hangup" aria-label="End Call" title="End Call" onClick={onEnd}>
      <CallEnd fontSize="small" />
    </button>
  </section>;
}
