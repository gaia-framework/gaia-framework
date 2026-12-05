import { Form, Button } from 'react-bootstrap';
import { useState, type ReactNode } from 'react';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import TuneOutlinedIcon from '@mui/icons-material/TuneOutlined';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import type { TranscriptionContext, TranscriptionModelCapability } from '@gaia-framework/browser-sdk';

const providerNames: Record<string, string> = { openai: 'OpenAI', azure: 'Azure Speech', groq: 'Groq', elevenlabs: 'ElevenLabs', google: 'Google Gemini', vertex: 'Vertex AI', meta: 'Meta', togetherai: 'Together AI' };

export function transcriptionProviderName(id: string): string {
  return providerNames[id] ?? id;
}

export function TranscriptionContextControls({ model, value, change, disabled }: { model?: TranscriptionModelCapability; value: TranscriptionContext; change: (value: TranscriptionContext) => void; disabled: boolean }) {
  if (!model?.settings.length) return null;
  const excludesKeywords = !!model.annotationExcludesKeywords;
  const annotationBlocked = (value.mode === 'smart' && !model.annotationsWithSmart) || (excludesKeywords && !!value.keywords?.length);
  const timestampsLabel = model.timestampGranularity === 'turn' ? 'turn timestamps' : 'word timestamps';
  return <details className="transcription-context-disclosure">
    <summary><TuneOutlinedIcon /><span>Improve accuracy <small>Optional</small></span></summary>
    <p className="transcription-helper">Add context or language hints relevant to your audio.</p>
    <div className="transcription-context">
    {model?.settings.includes('prompt') && <Form.Group controlId="transcription-prompt"><Form.Label>Context (optional)</Form.Label><Form.Control as="textarea" rows={2} maxLength={4096} disabled={disabled} value={value.prompt ?? ''} onChange={event => change({ ...value, prompt: event.target.value || undefined })} placeholder="Topic or terminology relevant to this audio" /></Form.Group>}
    {model?.settings.includes('keywords') && <Form.Group controlId="transcription-keywords"><Form.Label>Keywords (comma-separated)</Form.Label><Form.Control disabled={disabled || (excludesKeywords && (!!value.diarization || !!value.timestamps))} value={value.keywords?.join(',') ?? ''} onChange={event => change({ ...value, keywords: event.target.value ? event.target.value.split(',') : undefined })} placeholder="GAIA, AC-42" /><p className="transcription-helper">Up to {model.maxKeywords ?? 100} terms. Keep hints focused; 100 or fewer usually works best.{excludesKeywords && (value.diarization || value.timestamps) && ' Unavailable with speaker labels or word timestamps.'}</p></Form.Group>}
    {model?.settings.includes('languages') && <Form.Group controlId="transcription-languages"><Form.Label>{model.languageHintMode === 'single' ? 'Language hint (one code)' : 'Language hints (comma-separated codes)'}</Form.Label><Form.Control disabled={disabled} value={value.languages?.join(',') ?? ''} onChange={event => change({ ...value, languages: event.target.value ? event.target.value.split(',') : undefined })} placeholder={model.languageHintMode === 'single' ? 'en' : 'en,fr'} /></Form.Group>}
    {model.supportedLanguages && <p className="transcription-helper">Supported codes: {model.supportedLanguages.map(language => language.code).join(', ')}. Leave empty for detection; hints do not force a language.</p>}
    {model.languageHintFormat === 'bcp47' && <p className="transcription-helper">Use BCP-47 language tags, such as en-US, fr-FR, or es-419. Leave empty for automatic detection.</p>}
    {model.settings.includes('mode') && <Form.Group controlId="transcription-mode"><Form.Label>Transcript style</Form.Label><Form.Select disabled={disabled} value={value.mode ?? 'verbatim'} onChange={event => change({ ...value, mode: event.target.value as 'smart' | 'verbatim', ...(!model.annotationsWithSmart && { diarization: undefined, timestamps: undefined }) })}><option value="verbatim">Verbatim — preserve what was spoken</option><option value="smart">Smart — clean up and format speech</option></Form.Select><p className="transcription-helper">Smart removes fillers and applies formatting.{!model.annotationsWithSmart && " Use Verbatim for speaker labels or timestamps."}</p></Form.Group>}
    {model.settings.includes('diarization') && <Form.Check id="transcription-speakers" label="Identify speakers" disabled={disabled || annotationBlocked} checked={!!value.diarization} onChange={event => change({ ...value, diarization: event.target.checked, ...(event.target.checked && model.diarizationRequiresTimestamps && { timestamps: true }) })} />}
    {model.settings.includes('timestamps') && <Form.Check id="transcription-timestamps" label={`Include ${timestampsLabel}`} disabled={disabled || annotationBlocked || (!!value.diarization && model.diarizationRequiresTimestamps)} checked={!!value.timestamps} onChange={event => change({ ...value, timestamps: event.target.checked })} />}
    {model.diarizationRequiresTimestamps && <p className="transcription-helper">Google currently returns speaker labels only with word timestamps. Selecting speakers also enables timestamps.</p>}
    {model.annotationExcludesKeywords && <p className="transcription-helper">Speaker labels and timestamps require Verbatim with no keywords. Timestamps can reduce accuracy; attribution for three or more speakers is experimental.</p>}
    </div>
  </details>;
}

export function TranscriptionStatus({ status }: { status: string }) {
  const tone = status === 'Recording' ? 'recording' : ['Listening', 'Transcribing', 'Finalizing', 'Connecting'].includes(status) ? 'active'
    : status === 'Completed' ? 'complete' : ['Error', 'Failed'].includes(status) ? 'error' : 'idle';
  return <span role="status" className={`transcription-status ${tone}`}><span aria-hidden="true" />{status}</span>;
}

export function TranscriptPanel({ title = 'Transcript', text, emptyTitle, emptyDescription, label, status, children, actions }: {
  title?: string; text: string; emptyTitle: string; emptyDescription: string; label: string;
  status: string; children?: ReactNode; actions: ReactNode;
}) {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const activity: Record<string, [string, string]> = {
    Connecting: ['Connecting to transcription', 'Preparing a secure audio connection. You can cancel at any time.'],
    Listening: ['Listening to your audio', 'Live text appears below. Finalized turns will move into this transcript.'],
    Transcribing: ['Transcribing your audio', 'Your recording is being processed. The transcript will appear here.'],
    Finalizing: ['Finishing your transcript', 'Waiting for the remaining audio to be finalized.'],
    Completed: ['No speech detected', 'Try a recording with clearer speech or check your audio source.'],
    Cancelled: ['Session cancelled', 'No finalized text to show. Start a new session when you are ready.'],
    'Cancelled (output incomplete)': ['Transcription cancelled', 'The request stopped before a complete transcript was available.'],
    Error: ['Session interrupted', 'Check the error message in the setup panel before trying again.'],
    Failed: ['Transcription interrupted', 'Check the error message in the setup panel before trying again.'],
  };
  const [displayTitle, displayDescription] = activity[status] ?? [emptyTitle, emptyDescription];
  return <section className="transcription-panel transcription-result" aria-label={title}>
    <header className="transcription-panel-heading"><div><h2>{title}</h2><span className="transcription-helper">{words ? `${words} ${words === 1 ? 'word' : 'words'}` : 'Your words, organized'}</span></div><TranscriptionStatus status={status} /></header>
    <div className="transcription-result-body">
      {text ? <pre className="transcription-text" aria-label={label} aria-live="polite">{text}</pre>
        : <div className="transcription-empty" aria-label={label} aria-live="polite"><span className="transcription-empty-icon"><DescriptionOutlinedIcon /></span><h3>{displayTitle}</h3><p>{displayDescription}</p></div>}
      {children}
    </div>
    {actions}
  </section>;
}

export function normalizedContext(value: TranscriptionContext): TranscriptionContext {
  return { ...(value.prompt && { prompt: value.prompt }), ...(value.keywords && { keywords: value.keywords.map(word => word.trim()).filter(Boolean) }), ...(value.languages && { languages: value.languages.map(language => language.trim()).filter(Boolean) }), ...(value.mode && { mode: value.mode }), ...(value.diarization !== undefined && { diarization: value.diarization }), ...(value.timestamps !== undefined && { timestamps: value.timestamps }) };
}

export function formatTranscriptSegments(segments: { text: string; speaker?: string; startSeconds?: number; endSeconds?: number }[]): string {
  return segments.filter(segment => segment.text).map(segment => {
    const timing = segment.startSeconds !== undefined ? `[${segment.startSeconds.toFixed(2)}–${segment.endSeconds?.toFixed(2) ?? '…'}s] ` : '';
    return timing + (segment.speaker ? `Speaker ${segment.speaker}: ` : '') + segment.text;
  }).join('\n');
}

export function TranscriptActions({ text, data, clear, disabled }: { text: string; data: unknown; clear: () => void; disabled?: boolean }) {
  const [notice, setNotice] = useState('');
  const download = (json: boolean) => {
    const blob = new Blob([json ? JSON.stringify(data, null, 2) : text], { type: json ? 'application/json' : 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `transcription.${json ? 'json' : 'txt'}`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setNotice(`Download requested (${json ? 'JSON' : 'TXT'}).`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <div className="transcription-export">
    <div className="transcription-export-buttons">
      <Button variant="outline-secondary" disabled={!text} onClick={() => navigator.clipboard.writeText(text).then(() => setNotice('Copied to clipboard.')).catch(() => setNotice('Clipboard permission denied. Select and copy the transcript manually.'))}><ContentCopyOutlinedIcon />Copy</Button>
      <Button variant="outline-secondary" aria-label="Download TXT" disabled={!text} onClick={() => download(false)}><FileDownloadOutlinedIcon />TXT</Button>
      <Button variant="outline-secondary" aria-label="Download JSON" disabled={!text} onClick={() => download(true)}><FileDownloadOutlinedIcon />JSON</Button>
      <Button className="transcription-clear" variant="outline-secondary" disabled={disabled} onClick={() => { clear(); setNotice(''); }}><DeleteOutlineIcon />Clear</Button>
    </div>
    {notice && <span role="status" className="transcription-export-notice">{notice}</span>}
  </div>;
}
