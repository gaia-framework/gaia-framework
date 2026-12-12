import { Button } from 'react-bootstrap';
import MicNoneOutlinedIcon from '@mui/icons-material/MicNoneOutlined';
import TranslateIcon from '@mui/icons-material/Translate';
import RefreshIcon from '@mui/icons-material/Refresh';

interface Props {
  mode: 'transcription' | 'translation';
  retry: () => void;
}

export default function SpeechUnavailable({ mode, retry }: Readonly<Props>) {
  const translation = mode === 'translation';
  return (
    <section className="speech-unavailable">
      <span className="speech-unavailable-icon" aria-hidden="true">
        {translation ? <TranslateIcon /> : <MicNoneOutlinedIcon />}
      </span>
      <h2>
        {translation
          ? 'No live translation models are available.'
          : 'No file or live transcription models are available.'}
      </h2>
      <p>Ask your server administrator to enable a {mode} provider.</p>
      <Button type="button" variant="outline-secondary" onClick={retry}>
        <RefreshIcon aria-hidden="true" /> Check again
      </Button>
    </section>
  );
}
