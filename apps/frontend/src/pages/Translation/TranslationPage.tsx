import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Form } from 'react-bootstrap';
import TranslateIcon from '@mui/icons-material/Translate';
import StopCircleIcon from '@mui/icons-material/StopCircle';
import MicIcon from '@mui/icons-material/Mic';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';
import { getWebSocketRouteUrl } from '../../utils/websocketUtils';
import { useRealtimeTranslation } from '../../hooks/useRealtimeTranslation';
import { TranscriptionStatus } from '../Transcription/TranscriptionControls';
import SpeechUnavailable from '../Speech/SpeechUnavailable';
import type { TranslationCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import './TranslationPage.css';

export default function TranslationPage() {
  const { speechService } = useServices();
  const [capabilities, setCapabilities] = useState<TranslationCapabilities>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setCapabilities(undefined);
    setError('');
    setAttempt(current => current + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    speechService.translationCapabilities(controller.signal).then(result => {
      if (!controller.signal.aborted) setCapabilities(result);
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Could not load translation models.');
      }
    });
    return () => controller.abort();
  }, [speechService, attempt]);

  if (error) {
    return (
      <Alert variant="danger">
        {error} <Button variant="outline-danger" size="sm" onClick={retry}>Try again</Button>
      </Alert>
    );
  }
  if (!capabilities) return <output>Loading translation models…</output>;

  const options = capabilities.providers.flatMap(provider =>
    provider.configured && provider.targetLanguages.length ? provider.models.map(model => ({
      key: `${provider.id}/${model.id}`, provider, model,
    })) : [],
  );
  if (!options.length) return <SpeechUnavailable mode="translation" retry={retry} />;
  return <TranslationWorkspace options={options} />;
}

type ModelOption = {
  key: string;
  provider: TranslationCapabilities['providers'][number];
  model: { id: string; label: string };
};

function TranslationWorkspace({ options }: { readonly options: readonly ModelOption[] }) {
  const [modelKey, setModelKey] = useState(() =>
    options.find(option => option.key === 'openai/gpt-realtime-translate')?.key ?? options[0].key,
  );
  const { model, provider } = options.find(option => option.key === modelKey) ?? options[0];
  const [preferredLanguage, setPreferredLanguage] = useState('es');
  const selectedLanguage = provider.targetLanguages.find(language => language.code === preferredLanguage)
    ?? provider.targetLanguages.find(language => language.code === 'es')
    ?? provider.targetLanguages[0];
  const targetLanguage = selectedLanguage.code;
  const [noiseReductionEnabled, setNoiseReductionEnabled] = useState(true);
  const [playTranslatedAudio, setPlayTranslatedAudio] = useState(true);
  const [translatedTextCopied, setTranslatedTextCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const backendUrl = useMemo(() => getWebSocketRouteUrl('realtime/translations'), []);
  const {
    connectionStatus,
    sessionError,
    sourceTranscript,
    translatedTranscript,
    transcriptLanguage,
    events,
    startSession,
    endSession,
    clearTranscripts,
  } = useRealtimeTranslation({
    backendUrl,
    targetLanguage,
    platform: provider.id,
    model: model.id,
    noiseReductionEnabled: provider.supportsNoiseReduction ? noiseReductionEnabled : undefined,
    playTranslatedAudio,
  });

  const displayedLanguage = translatedTranscript && transcriptLanguage !== targetLanguage
    ? options.flatMap(option => option.provider.targetLanguages).find(language => language.code === transcriptLanguage)?.label ?? transcriptLanguage
    : selectedLanguage.label;
  const isConnected = connectionStatus !== 'Disconnected' && connectionStatus !== 'Error';

  useEffect(() => () => {
    if (copiedTimerRef.current) {
      window.clearTimeout(copiedTimerRef.current);
    }
  }, []);

  const copyTranslatedText = async () => {
    if (!translatedTranscript) {
      return;
    }

    setCopyError('');
    try { await navigator.clipboard.writeText(translatedTranscript); }
    catch { setCopyError('Could not copy. Select the translated text and copy it manually.'); return; }
    setTranslatedTextCopied(true);
    if (copiedTimerRef.current) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => setTranslatedTextCopied(false), 1600);
  };

  return (
    <section className="translation-content" aria-label="Live translation">
        <header className="translation-header">
          <div><h2>Live translation</h2><p>Speak naturally. Read and optionally hear another language.</p></div>
          <TranscriptionStatus status={connectionStatus} />
        </header>

        {sessionError && <Alert variant="danger">{sessionError}</Alert>}
        <section className="translation-toolbar">
          <div className="translation-toolbar-main">
            <Form.Group className="translation-control" controlId="translation-model">
              <Form.Label>Translation model</Form.Label>
              <Form.Select value={modelKey} onChange={event => setModelKey(event.target.value)} disabled={isConnected}>
                {options.map(option => (
                  <option key={option.key} value={option.key}>{option.model.label} · {option.provider.id}</option>
                ))}
              </Form.Select>
            </Form.Group>
            <Form.Group className="translation-control" controlId="translation-language">
              <Form.Label>Target Language</Form.Label>
              <Form.Select
                value={targetLanguage}
                onChange={(event) => setPreferredLanguage(event.target.value)}
                disabled={isConnected}
              >
                {provider.targetLanguages.map(language => (
                  <option key={language.code} value={language.code}>{language.label}</option>
                ))}
              </Form.Select>
            </Form.Group>
            <div className="translation-actions">
              {isConnected ? (
                <Button variant="primary" onClick={endSession}>
                  <StopCircleIcon fontSize="small" />
                  Stop
                </Button>
              ) : (
                <Button variant="primary" onClick={startSession} disabled={!targetLanguage}>
                  <MicIcon fontSize="small" />
                  Start
                </Button>
              )}
              <Button variant="outline-secondary" onClick={() => { clearTranscripts(); setTranslatedTextCopied(false); setCopyError(''); }} disabled={isConnected || (!sourceTranscript && !translatedTranscript)}>
                <DeleteSweepIcon fontSize="small" />
                Clear
              </Button>
            </div>
          </div>

          <div className="translation-settings-row">
            {provider.supportsNoiseReduction && <div><Form.Check
              className="translation-setting-toggle"
              type="switch"
              id="translation-noise-reduction"
              label="Noise reduction"
              checked={noiseReductionEnabled}
              disabled={isConnected}
              onChange={(event) => setNoiseReductionEnabled(event.target.checked)}
            /><p>Reduce background noise from your microphone.</p></div>}
            <div><Form.Check
              className="translation-setting-toggle"
              type="switch"
              id="translation-play-audio"
              label="Play translated audio"
              checked={playTranslatedAudio}
              onChange={(event) => setPlayTranslatedAudio(event.target.checked)}
            /><p>Hear the translation as well as reading it. Headphones help avoid feedback.</p></div>
          </div>
        </section>

        <div className="translation-live-grid">
          <article className="translation-panel">
            <div className="translation-panel-heading">
              <div><h3>Original speech</h3><span className="transcription-helper">What you say</span></div><MicIcon aria-hidden="true" />
            </div>
            <div className={`translation-transcript${sourceTranscript ? '' : ' is-empty'}`} aria-label="Original speech transcript" aria-live="polite">
              {sourceTranscript || <div className="translation-empty"><MicIcon /><strong>{connectionStatus === 'Ready' ? 'Listening to your speech' : 'Your speech appears here'}</strong><p>Choose a target language and select Start. Your original words stay alongside the translation.</p></div>}
            </div>
          </article>

          <article className="translation-panel translated">
            <div className="translation-panel-heading">
              <div><h3>{displayedLanguage}</h3><span className="transcription-helper">Translation</span></div>
              <Button
                className="translation-copy-button"
                variant="outline-secondary"
                size="sm"
                onClick={() => void copyTranslatedText()}
                disabled={!translatedTranscript}
                aria-label="Copy translated text"
                title="Copy translated text"
              >
                {translatedTextCopied ? <CheckIcon fontSize="small" /> : <ContentCopyIcon fontSize="small" />}
                {translatedTextCopied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <div className={`translation-transcript translated-text${translatedTranscript ? '' : ' is-empty'}`} aria-label="Translated speech transcript" aria-live="polite">
              {translatedTranscript || <div className="translation-empty"><TranslateIcon /><strong>{isConnected ? 'Waiting for translated speech' : 'A new language, side by side'}</strong><p>Your {selectedLanguage.label} translation will appear here as audio is processed.</p></div>}
            </div>
            {copyError && <Alert variant="danger">{copyError}</Alert>}
          </article>
        </div>

        <details className="translation-events transcription-diagnostics">
          <summary>Session diagnostics <span>Connection activity</span></summary>
          <div className="translation-event-list">
            {events.length > 0
              ? events.slice(-40).map((event, index) => <div key={`${event}-${index}`}>{event}</div>)
              : <span>No events yet. Start a session to view connection activity.</span>}
          </div>
        </details>
        <footer className="transcription-footnote">Switching speech tools stops the active session and clears page-only text. Copy anything you want to keep before leaving. Translation changes the language; transcription keeps the spoken language.</footer>
    </section>
  );
}
