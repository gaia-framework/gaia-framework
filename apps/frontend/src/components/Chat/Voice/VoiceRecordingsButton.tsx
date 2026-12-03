import { useState, type ReactNode } from 'react';
import AudioFileOutlinedIcon from '@mui/icons-material/AudioFileOutlined';
import { Button, Dropdown, Modal } from 'react-bootstrap';
import { useTheme } from '../../../hooks/useTheme';
import { VoiceSessionRecordings } from './VoiceSessionRecordings';
import { useMessageAudioExport } from '../../../hooks/audio/useMessageAudioExport';
import './VoiceRecordingsButton.css';

export function VoiceRecordingsButton({ sessionId, entryId, active = false, compact = false, renderTrigger }: Readonly<{
  sessionId: string; entryId?: string; active?: boolean; compact?: boolean;
  renderTrigger?: (actions: Readonly<{ openRecordings: () => void; saveAudio: () => void; exporting: boolean }>) => ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const { theme } = useTheme();
  const download = useMessageAudioExport(sessionId, entryId);

  const renderRecordingTrigger = () => {
    if (renderTrigger) {
      return renderTrigger({ openRecordings: () => setOpen(true), saveAudio: () => void download.save(), exporting: download.exporting });
    }

    if (compact && entryId) return <Dropdown>
      <Dropdown.Toggle size="sm" variant="link" className="voice-recordings-button" aria-label="Message audio options" title="Message audio options">•••</Dropdown.Toggle>
      <Dropdown.Menu className={`message-audio-menu ${theme}`}>
        <Dropdown.Item disabled={download.exporting} onClick={() => void download.save()}>Export message audio</Dropdown.Item>
        <Dropdown.Item onClick={() => setOpen(true)}>Call recordings & export</Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>;

    return <Button size="sm" variant="outline-secondary" className="voice-recordings-button voice-recordings-open" onClick={() => setOpen(true)}
      aria-label="Call recordings and export" title="Call recordings and export">{compact ? '•••' : <><AudioFileOutlinedIcon fontSize="small" /><span className="voice-recordings-label">Recordings</span></>}</Button>;
  };

  return <>
    {renderRecordingTrigger()}
    {download.error && <small role="status">{download.error}</small>}
    <Modal aria-labelledby="voicerecordingsbutton-call-recordings" show={open} onHide={() => setOpen(false)} centered size="lg" scrollable
      dialogClassName={`custom-modal voice-recordings-modal ${theme}`}>
      <Modal.Header closeButton><Modal.Title id="voicerecordingsbutton-call-recordings">Call recordings</Modal.Title></Modal.Header>
      <Modal.Body>{open && <VoiceSessionRecordings sessionId={sessionId} active={active} />}</Modal.Body>
    </Modal>
  </>;
}
