import { useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { LiveVideoControl } from './LiveVideoControl';
import { VoiceMediaRow } from './VoiceMediaRow';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import { LiveVoiceInput } from './LiveVoiceInput';
import './LiveVoiceControls.css';
import { VoiceActivity, type VideoReview } from './VoiceActivity';
import { VoiceRecordingsButton } from './VoiceRecordingsButton';
export { VoiceSessionRecordings } from './VoiceSessionRecordings';

export function LiveVoiceControls({ live, ready, recordingAllowed, compact = false, showInput = !compact, onReturn, onEnd }: Readonly<{
  live: ReturnType<typeof useLiveVoiceProtocol>; ready: boolean; recordingAllowed: boolean; compact?: boolean; showInput?: boolean; onReturn?: () => void;
  onEnd?: () => void;
}>) {
  const recordingId = useId();
  const [videoReview, setVideoReview] = useState<VideoReview>();
  return <div className="voice-live-controls">
    {ready && live.briefing && <section className="voice-briefing-offer d-flex flex-wrap align-items-center gap-2 my-2" aria-label="Spoken briefing">
      <span role="status">{live.briefing.count === 1 ? '1 update' : live.briefing.count + ' updates'} · Say “Read my briefing”</span>
      <Button size="sm" onClick={() => void live.briefing?.answer('accept')}>Read aloud</Button>
      <Button variant="outline-secondary" size="sm" onClick={() => void live.briefing?.answer('decline')}>Not now</Button>
    </section>}
    {!onReturn && live.error && <div role="alert">{live.error}</div>}
    {live.autoplayBlocked && <Button size="sm" variant="outline-secondary" onClick={live.resumeAudio}>Resume audio</Button>}
    <VoiceMediaRow live={live} ready={ready} compact={compact}>
      {ready && live.videoSharing && !onReturn && <LiveVideoControl key={live.videoSharing.generation}
        live={live} onEnd={onEnd} reviewRef={setVideoReview}
        streamOptions={live.videoSharing.streamOptions}
        send={live.videoSharing.send} providerDelegation={live.videoSharing.providerDelegation} />}
      {!onReturn && live.sessionId && <VoiceRecordingsButton sessionId={live.sessionId} active={ready} />}
      {!onReturn && recordingAllowed && <Form.Check id={recordingId} type="switch" label="Record full call" checked={live.recording} disabled={!ready}
        title="Save your microphone and GAIA audio from the moment you turn this on."
        onChange={event => live.setRecording(event.target.checked)} />}
      {!onReturn && live.recordingStatus !== 'off' && (!compact || live.recording || live.recordingStatus === 'partial') && <span role="status">{live.recording
        ? `Full call recording${live.recordingStatus === 'partial' ? ' · partial' : ''}` : `Saved audio: ${live.recordingStatus}`}</span>}
      <div className="voice-call-secondary-actions">
        <VoiceActivity key={live.conversationId} live={live} onReturn={onReturn} videoReview={videoReview} />
      </div>
    </VoiceMediaRow>
    {showInput && <details hidden={!!onReturn} className="voice-input-disclosure"><summary>Send text or images</summary><LiveVoiceInput live={live} ready={ready} /></details>}
  </div>;
}
