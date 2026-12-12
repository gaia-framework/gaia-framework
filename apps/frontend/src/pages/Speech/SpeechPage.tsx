import { FiMic } from 'react-icons/fi';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { NavLink, Navigate, useParams } from 'react-router-dom';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import TranslateIcon from '@mui/icons-material/Translate';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import { useTheme } from '../../hooks/useTheme';
import TranscriptionPage from '../Transcription/TranscriptionPage';
import MyVoices from './MyVoices';
import TranslationPage from '../Translation/TranslationPage';
import '../Transcription/TranscriptionPage.css';
import './SpeechPage.css';

export default function SpeechPage() {
  const { theme } = useTheme();
  const { mode } = useParams();
  if (mode !== 'transcription' && mode !== 'translation' && mode !== 'voices')
    return <Navigate to="/speech/transcription" replace />;
  return (
    <main className={`speech-page workspace-page-scroll transcription-page ${theme}`}>
      <div className="workspace-page-body">
        <WorkspacePageHeader title="Speech" icon={<FiMic />}
          description="Transcribe a recording, translate live audio or manage your voices." />
        <nav className="speech-navigation" aria-label="Speech tools">
          <NavLink to="/speech/transcription">
            <DescriptionOutlinedIcon />
            <span>
              <strong>Transcription</strong> <small>Audio to text · File or live</small>
            </span>
          </NavLink>
          <NavLink to="/speech/translation">
            <TranslateIcon />
            <span>
              <strong>Translation</strong> <small>Live speech in another language</small>
            </span>
          </NavLink>
          <NavLink to="/speech/voices">
            <GraphicEqIcon />
            <span>
              <strong>My voices</strong> <small>Personal voices for read-aloud</small>
            </span>
          </NavLink>
        </nav>
        {mode === 'voices' ? (
          <MyVoices />
        ) : mode === 'transcription' ? (
          <TranscriptionPage />
        ) : (
          <TranslationPage />
        )}
      </div>
    </main>
  );
}
