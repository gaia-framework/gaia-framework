import { useEffect, useState } from 'react';
import { Alert, Spinner, Tabs, Tab } from 'react-bootstrap';
import UploadFileOutlinedIcon from '@mui/icons-material/UploadFileOutlined';
import MicNoneOutlinedIcon from '@mui/icons-material/MicNoneOutlined';
import type { TranscriptionCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { FileTranscription } from './FileTranscription';
import { LiveTranscription } from './LiveTranscription';
import './TranscriptionPage.css';

export default function TranscriptionPage() {
  const { speechService } = useServices();
  const [capabilities, setCapabilities] = useState<TranscriptionCapabilities>();
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    speechService.transcriptionCapabilities(abort.signal).then(setCapabilities).catch(cause => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load transcription capabilities.');
    });
    return () => abort.abort();
  }, [speechService]);
  return <section aria-label="Transcription tools">
    <div className="transcription-mode-heading"><h2>Transcription</h2><p className="transcription-helper">Keep the spoken language. Choose a recording or live audio.</p></div>
    {error && <Alert variant="danger">{error}</Alert>}
    {!capabilities && !error && <Spinner aria-label="Loading transcription models" />}
    {capabilities && <Tabs defaultActiveKey="file" id="transcription-tabs" mountOnEnter unmountOnExit>
      <Tab eventKey="file" title={<><UploadFileOutlinedIcon /> File</>}><FileTranscription capabilities={capabilities} /></Tab>
      <Tab eventKey="live" title={<><MicNoneOutlinedIcon /> Live</>}><LiveTranscription capabilities={capabilities} /></Tab>
    </Tabs>}
    <footer className="transcription-footnote">Transcripts stay on this page until you leave. Copy or download anything you want to keep. Provider access is checked when you transcribe.</footer>
  </section>;
}
