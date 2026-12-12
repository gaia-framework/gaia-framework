import { useId, useState } from 'react';
import MicNoneRoundedIcon from '@mui/icons-material/MicNoneRounded';
import { Alert, Button, Modal } from 'react-bootstrap';
import { MAX_RECORDING_SECONDS, useAudioRecorder } from '../../../hooks/audio/useAudioRecorder';
import { useTheme } from '../../../hooks/useTheme';
import { recordedAudioFile } from '../../../utils/chatAttachments';

type Props = Readonly<{
  limit?: number;
  maxDuration?: number;
  disabled: boolean;
  append: (files: File[]) => Promise<boolean>;
}>;

function elapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function AudioAttachmentRecorder({ disabled, append, limit: recordingLimit, maxDuration }: Props) {
  const limit = Math.min(recordingLimit ?? MAX_RECORDING_SECONDS, maxDuration ?? Infinity);
  const { theme } = useTheme();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const recorder = useAudioRecorder(limit);
  const { audioBlob, audioURL, isStarting, isRecording, isPaused, error } = recorder;

  function close() {
    recorder.discardRecording();
    setOpen(false);
  }

  function start() {
    recorder.discardRecording();
    setOpen(true);
    void recorder.startRecording();
  }

  const recording = audioBlob && recordedAudioFile(audioBlob);

  async function attach() {
    if (!recording || attaching) return;
    setAttaching(true);
    try {
      if (await append([recording])) close();
    } finally {
      setAttaching(false);
    }
  }

  return (
    <>
      <button type="button" className="icon-button" title="Record audio" aria-label="Record audio"
        disabled={disabled} onClick={start}>
        <MicNoneRoundedIcon />
      </button>

      <Modal centered show={open} onHide={close} backdrop="static" keyboard={!attaching}
        data-bs-theme={theme} aria-labelledby={titleId}>
        <Modal.Header closeButton={!attaching}>
          <Modal.Title id={titleId}>Record audio</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {isStarting && <div role="status">Waiting for microphone permission…</div>}
          {!isStarting && !isRecording && !error && !audioBlob && <div role="status">Preparing your audio…</div>}
          {error && <Alert variant="danger" className="mb-0">{error}</Alert>}
          {isRecording && (
            <>
              <div className="d-flex align-items-center gap-2 mb-2">
                <span className={isPaused ? 'text-body-secondary' : 'text-danger'} aria-hidden="true">●</span>
                <strong role="status">{isPaused ? 'Paused' : 'Recording'}</strong>
                <span className="ms-auto font-monospace" role="timer">
                  {elapsed(recorder.recordingDuration)} / {elapsed(limit)}
                </span>
              </div>
              <small className="text-body-secondary">Finish to review the clip before attaching it to your message.</small>
            </>
          )}
          {audioBlob && !recording && <Alert variant="danger" className="mb-0">Unable to read this recording. Try again or attach an audio file.</Alert>}
          {recording && audioURL && <audio className="w-100" aria-label="Preview recording" controls src={audioURL} />}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" className="me-auto" disabled={attaching} onClick={close}>Cancel</Button>
          {isRecording && (
            <>
              <Button variant="outline-secondary" onClick={isPaused ? recorder.resumeRecording : recorder.pauseRecording}>
                {isPaused ? 'Resume' : 'Pause'}
              </Button>
              <Button onClick={recorder.stopRecording}>Finish</Button>
            </>
          )}
          {(audioBlob || error) && <Button variant="outline-secondary" disabled={attaching} onClick={start}>Retake</Button>}
          {recording && <Button disabled={attaching} onClick={() => void attach()}>Attach audio</Button>}
        </Modal.Footer>
      </Modal>
    </>
  );
}
