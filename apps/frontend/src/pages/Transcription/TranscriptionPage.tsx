import { useEffect, useState } from 'react';
import { Alert, Button, Spinner, Tabs, Tab } from 'react-bootstrap';
import UploadFileOutlinedIcon from '@mui/icons-material/UploadFileOutlined';
import MicNoneOutlinedIcon from '@mui/icons-material/MicNoneOutlined';
import type { TranscriptionCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { FileTranscription } from './FileTranscription';
import { LiveTranscription } from './LiveTranscription';
import SpeechUnavailable from '../Speech/SpeechUnavailable';
import './TranscriptionPage.css';

export default function TranscriptionPage() {
  const { speechService } = useServices();
  const [capabilities, setCapabilities] = useState<TranscriptionCapabilities>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setCapabilities(undefined);
    setError('');
    setAttempt(current => current + 1);
  };

  useEffect(() => {
    const abort = new AbortController();
    speechService.transcriptionCapabilities(abort.signal).then(result => {
      if (!abort.signal.aborted) setCapabilities(result);
    }).catch(cause => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load transcription capabilities.');
    });
    return () => abort.abort();
  }, [speechService, attempt]);

  if (error) {
    return (
      <Alert variant="danger">
        {error} <Button variant="outline-danger" size="sm" onClick={retry}>Try again</Button>
      </Alert>
    );
  }
  if (!capabilities) return <Spinner aria-label="Loading transcription models" />;

  const models = capabilities.providers.filter(provider => provider.configured).flatMap(provider => provider.models);
  const file = models.some(model => model.modes.includes('file'));
  const live = models.some(model => model.modes.includes('live'));
  if (!file && !live) return <SpeechUnavailable mode="transcription" retry={retry} />;

  return (
    <section aria-label="Transcription tools">
      <div className="transcription-mode-heading">
        <h2>Transcription</h2>
        <p className="transcription-helper">Turn speech into text in the language spoken.</p>
      </div>
      <Tabs defaultActiveKey={file ? 'file' : 'live'} id="transcription-tabs" mountOnEnter unmountOnExit>
        <Tab eventKey="file" disabled={!file} title={<><UploadFileOutlinedIcon /> File</>}>
          {file && <FileTranscription capabilities={capabilities} />}
        </Tab>
        <Tab eventKey="live" disabled={!live} title={<><MicNoneOutlinedIcon /> Live</>}>
          {live && <LiveTranscription capabilities={capabilities} />}
        </Tab>
      </Tabs>
      <footer className="transcription-footnote">
        Transcripts stay on this page until you leave. Copy or download anything you want to keep.
        Provider access is checked when you transcribe.
      </footer>
    </section>
  );
}
