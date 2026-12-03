import { useId } from 'react';
import { Button, Form } from 'react-bootstrap';
import MicIcon from '@mui/icons-material/Mic';
import MicOffIcon from '@mui/icons-material/MicOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import { LiveVoiceInput } from './LiveVoiceInput';
import './LiveVoiceControls.css';
import { VoiceActivity } from './VoiceActivity';
import { VoiceRecordingsButton } from './VoiceRecordingsButton';
export { VoiceSessionRecordings } from './VoiceSessionRecordings';

export function LiveVoiceControls({ live, ready, recordingAllowed, compact = false, showInput = !compact }: {
  live: ReturnType<typeof useLiveVoiceProtocol>; ready: boolean; recordingAllowed: boolean; compact?: boolean; showInput?: boolean;
}) {
  const recordingId = useId();
  return <div>
    {live.error && <div role="alert">{live.error}</div>}
    {live.autoplayBlocked && <Button size="sm" variant="outline-secondary" onClick={live.resumeAudio}>Resume audio</Button>}
    <div className="voice-call-inline-controls voice-call-media-controls">
      <Button size="sm" variant="outline-secondary" disabled={!ready} aria-pressed={live.microphoneMuted}
        aria-label={live.microphoneMuted ? 'Unmute microphone' : 'Mute microphone'} title={live.microphoneMuted ? 'Unmute microphone' : 'Mute microphone'}
        onClick={() => live.setMicrophoneMuted(!live.microphoneMuted)}>{compact ? live.microphoneMuted ? <MicOffIcon fontSize="small" /> : <MicIcon fontSize="small" /> : live.microphoneMuted ? 'Unmute microphone' : 'Mute microphone'}</Button>
      <Button size="sm" variant="outline-secondary" disabled={!ready} aria-pressed={live.outputMuted}
        aria-label={live.outputMuted ? 'Unmute speaker' : 'Mute speaker'} title={live.outputMuted ? 'Unmute speaker' : 'Mute speaker'}
        onClick={() => live.setOutputMuted(!live.outputMuted)}>{compact ? live.outputMuted ? <VolumeOffIcon fontSize="small" /> : <VolumeUpIcon fontSize="small" /> : live.outputMuted ? 'Unmute speaker' : 'Mute speaker'}</Button>
      {recordingAllowed && <Form.Check id={recordingId} type="switch" label="Record full call" checked={live.recording} disabled={!ready}
        title="Save your microphone and GAIA audio from the moment you turn this on."
        onChange={event => live.setRecording(event.target.checked)} />}
      {live.recordingStatus !== 'off' && (!compact || live.recording || live.recordingStatus === 'partial') && <span role="status">{live.recording
        ? `Full call recording${live.recordingStatus === 'partial' ? ' · partial' : ''}` : `Saved audio: ${live.recordingStatus}`}</span>}
      <div className="voice-call-secondary-actions">
        <VoiceActivity key={live.conversationId} live={live} />
        {live.sessionId && <VoiceRecordingsButton sessionId={live.sessionId} active={ready} />}
      </div>
    </div>
    {showInput && <details className="voice-input-disclosure"><summary>Send text or images</summary><LiveVoiceInput live={live} ready={ready} /></details>}
  </div>;
}
