import { useState } from 'react';
import { Alert, Form, Modal, Button, Spinner } from 'react-bootstrap';
import { useAudioRecorder } from '../../hooks/audio/useAudioRecorder';
import RecordingControls from '../Audio/RecordingControls';
import { useTheme } from '../../hooks/useTheme';
import { speechProviderName } from '../../utils/speechProviderName';
import './CloneVoiceModal.css';

interface CloneVoiceModalProps {
  show: boolean;
  providers?: string[];
  onHide: () => void;
  onSave: (
    name: string,
    description: string,
    labels?: string,
    provider?: string,
    file?: File | null,
  ) => void;
  loading: boolean;
  error?: string;
}

function recordingFile(blob: Blob): File {
  const format = blob.type.split(';')[0];
  const extensions: Record<string, string> = {
    'audio/webm': 'webm',
    'video/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/wav': 'wav',
    'audio/mpeg': 'mp3',
  };

  return new File([blob], `voice-sample.${extensions[format] ?? 'webm'}`, { type: blob.type });
}

export default function CloneVoiceModal({
  show,
  onHide,
  onSave,
  providers = ['elevenlabs'],
  loading,
  error,
}: Readonly<CloneVoiceModalProps>) {
  const [provider, setProvider] = useState(providers[0]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<'upload' | 'record'>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const { theme } = useTheme();
  const recording = useAudioRecorder();
  const sample = mode === 'record' ? recording.audioBlob : file;
  const tooLarge = (sample?.size ?? 0) > 10 * 1024 * 1024;
  const microphoneBusy = recording.isStarting || recording.isRecording;
  const canSave =
    name.trim().length > 0 && consent && !!sample?.size && !tooLarge && !microphoneBusy;

  const save = () => {
    if (!canSave || loading) return;

    const audioFile =
      mode === 'record' && recording.audioBlob ? recordingFile(recording.audioBlob) : file;

    onSave(name.trim(), description.trim(), undefined, provider, audioFile);
  };

  return (
    <Modal aria-labelledby="clonevoicemodal-clone-your-voice"
      show={show}
      onHide={loading ? () => undefined : onHide}
      centered
      scrollable
      dialogClassName={`clone-voice-modal clone-voice-modal--${theme}`}
      backdrop={loading ? 'static' : true}
      keyboard={!loading}
    >
      <Modal.Header closeButton={!loading}>
        <Modal.Title id="clonevoicemodal-clone-your-voice">Clone your voice</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        <p>
          Use a clear recording of one speaker. About 1–2 minutes without music or background noise
          works best. Samples are sent to {speechProviderName(provider)}.
          {provider === 'minimax' && ' MiniMax accepts recordings from 10 seconds to 5 minutes.'}
        </p>
        <fieldset disabled={loading}>
          {providers.length > 1 && (
            <Form.Group className="mb-3" controlId="clone-provider">
              <Form.Label>Provider</Form.Label>
              <Form.Select value={provider} onChange={(event) => setProvider(event.target.value)}>
                {providers.map((id) => (
                  <option key={id} value={id}>{speechProviderName(id)}</option>
                ))}
              </Form.Select>
            </Form.Group>
          )}
          <Form.Group className="mb-3" controlId="clone-name">
            <Form.Label>Voice name</Form.Label>
            <Form.Control
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </Form.Group>
          <Form.Group className="mb-3" controlId="clone-description">
            <Form.Label>Description (optional)</Form.Label>
            <Form.Control
              value={description}
              maxLength={1000}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Form.Group>
          <Form.Check
            id="clone-upload"
            type="radio"
            name="sample-source"
            label="Upload a recording"
            checked={mode === 'upload'}
            disabled={microphoneBusy}
            onChange={() => setMode('upload')}
          />
          <Form.Check
            id="clone-record"
            type="radio"
            name="sample-source"
            label="Record with microphone"
            checked={mode === 'record'}
            disabled={microphoneBusy}
            onChange={() => setMode('record')}
          />
          <div className="my-3">
            {mode === 'upload' ? (
              <Form.Group controlId="clone-file">
                <Form.Label>Audio sample (up to 10 MiB)</Form.Label>
                <Form.Control
                  type="file"
                  accept="audio/*,.webm"
                  onChange={(event) =>
                    setFile((event.target as HTMLInputElement).files?.[0] ?? null)
                  }
                />
              </Form.Group>
            ) : (
              <RecordingControls
                {...recording}
                formatDuration={(seconds) =>
                  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
                }
              />
            )}
          </div>
          {recording.error && <Alert variant="danger">{recording.error}</Alert>}
          {tooLarge && <Alert variant="danger">Choose a sample smaller than 10 MiB.</Alert>}
          <Form.Check
            id="clone-consent"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
            label="This is my voice, or I have the speaker’s permission to clone and use it."
          />
        </fieldset>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onHide} disabled={loading}>
          Cancel
        </Button>
        <Button onClick={save} disabled={loading || !canSave}>
          {loading ? (
            <>
              <Spinner size="sm" animation="border" /> Creating voice…
            </>
          ) : (
            'Create voice'
          )}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
