import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import UploadOutlined from '@mui/icons-material/UploadOutlined';
import MusicNoteOutlined from '@mui/icons-material/MusicNoteOutlined';
import GraphicEqOutlined from '@mui/icons-material/GraphicEqOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import type { MediaDto, MusicFormat, MusicGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useNotifications } from '../../hooks/useNotifications';
import { formatBytes, mediaTitle } from './mediaPresentation';
import SavedMediaPicker from './SavedMediaPicker';
import SavedAudio from './SavedAudio';

type Mode = 'create' | 'reference' | 'edit';
const promptLimit = 8000;

function canUse(item: MediaDto, mode: Mode, model: MusicGenerationModelInfo) {
  if (item.type !== 'audio' || item.status !== 'ready') return false;
  if (mode === 'edit') {
    return item.generationModel === model.id && item.metadata?.editable === true;
  }
  const caps = model.capabilities;
  return ['audio/mpeg', 'audio/wav'].includes(item.mimeType) && item.fileSize <= caps.maxReferenceBytes &&
    (item.duration == null || (item.duration >= caps.minReferenceSeconds && item.duration <= caps.maxReferenceSeconds));
}

const hints: Record<Mode, string> = {
  create: 'Describe the genre, mood and length. Include lyrics or ask for an instrumental.',
  reference: 'Use music without speech or vocals. Describe what to keep or change.',
  edit: 'Include timestamps to change a specific section, or describe how to extend the song.',
};

const examples: Record<Mode, string> = {
  create: 'An upbeat jazz instrumental with brushed drums and warm brass…',
  reference: 'Keep the rhythm and build a new melody with strings…',
  edit: 'Add a piano solo from 0:15 to 0:30…',
};

function MusicModes({ mode, model, onChange }: Readonly<{
  mode: Mode;
  model: MusicGenerationModelInfo;
  onChange: (mode: Mode) => void;
}>) {
  const name = useId();
  const { audioReference, editing } = model.capabilities;
  if (!audioReference && !editing) return null;

  const choices = [
    { value: 'create', label: 'New song', Icon: MusicNoteOutlined, enabled: true },
    { value: 'reference', label: 'Reference', Icon: GraphicEqOutlined, enabled: audioReference },
    { value: 'edit', label: 'Edit song', Icon: EditOutlined, enabled: editing },
  ] as const;

  return (
    <fieldset className="music-modes">
      <legend className="visually-hidden">Start from</legend>
      {choices.filter(choice => choice.enabled).map(({ value, label, Icon }) => (
        <label key={value}>
          <input type="radio" className="visually-hidden" name={name} value={value}
            checked={mode === value} onChange={() => onChange(value)} />
          <Icon fontSize="small" aria-hidden="true" />{label}
        </label>
      ))}
    </fieldset>
  );
}

export default function MusicComposer({ models, edit, onClose, onUploaded }: Readonly<{
  models: MusicGenerationModelInfo[];
  edit?: MediaDto;
  onClose: () => void;
  onUploaded: () => void;
}>) {
  const { theme } = useTheme();
  const { mediaService, libraryRenderService } = useServices();
  const { createNotification } = useNotifications();
  const title = useId();
  const [model, setModel] = useState(() => models.find(m => m.id === edit?.generationModel) ?? models[0]);
  const [format, setFormat] = useState(model.capabilities.formats[0]);
  const [mode, setMode] = useState<Mode>(edit ? 'edit' : 'create');
  const [sources, setSources] = useState<Partial<Record<'reference' | 'edit', MediaDto>>>({ edit });
  const source = mode === 'create' ? undefined : sources[mode];
  const [tracks, setTracks] = useState<MediaDto[]>([]);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [result, setResult] = useState<MediaDto>();
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const upload = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const generationAlert = useRef<HTMLDivElement>(null);
  const caps = model.capabilities;
  const locked = saving || progress !== undefined;
  const noEditableSongs = mode === 'edit' && !source && !loading && !loadFailed && !tracks.length && !next;

  useEffect(() => () => upload.current?.abort(), []);

  useEffect(() => {
    if (error) generationAlert.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    if (mode === 'create' || saving || result) return;
    let active = true;
    setLoadFailed(false);
    setLoading(true);
    void mediaService.listMedia({ type: 'audio', limit: 48, cursor }).then(page => {
      if (!active) return;
      setTracks(current => [...current, ...page.items.filter(item => canUse(item, mode, model) &&
        !current.some(saved => saved.id === item.id))]);
      setNext(page.nextCursor);
    }).catch(() => {
      if (active) setLoadFailed(true);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [mediaService, model, mode, cursor, attempt, saving, result]);

  function changeMode(value: Mode) {
    setError('');
    setUploadError('');
    setMode(value);
    setTracks([]);
    setCursor(undefined);
    setNext(null);
  }

  function selectSource(track: MediaDto | null) {
    if (mode === 'create') return;
    setError('');
    setUploadError('');
    setSources(current => ({ ...current, [mode]: track ?? undefined }));
  }

  async function addRecording(file: File) {
    if (upload.current || saving) return;
    setError('');
    const mime = file.name.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg';
    if (!/\.(mp3|wav)$/i.test(file.name) || !file.size || file.size > caps.maxReferenceBytes) {
      setUploadError(`Choose an MP3 or WAV up to ${formatBytes(caps.maxReferenceBytes)}.`);
      return;
    }
    const controller = new AbortController();
    upload.current = controller;
    setUploadError('');
    setProgress(0);
    try {
      const item = await mediaService.uploadRecording(file, mime, caps.uploadPartBytes, controller.signal,
        (sent, total) => setProgress(Math.round(100 * sent / total)));
      if (controller.signal.aborted) return;
      onUploaded();
      if (!canUse(item, 'reference', model)) {
        setUploadError('Recording saved, but it does not meet the reference requirements. Your selection is unchanged.');
        return;
      }
      setTracks(current => [item, ...current.filter(track => track.id !== item.id)]);
      selectSource(item);
    } catch {
      if (!controller.signal.aborted) setUploadError('Upload failed. Check the audio format and length. Your selection is unchanged.');
    } finally {
      upload.current = null;
      setProgress(undefined);
    }
  }

  async function generate() {
    if (locked || !prompt.trim() || (mode !== 'create' && !source)) return;
    setSaving(true);
    setError('');
    setUploadError('');
    try {
      const response = await libraryRenderService.generateMusic({
        model: model.id, prompt: prompt.trim(), format,
        ...(mode === 'reference' && { referenceMediaId: source?.id }),
        ...(mode === 'edit' && { editMediaId: source?.id }),
      }, new AbortController(), createNotification);
      setResult(response.media[0]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Check your library before generating again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal show centered scrollable dialogClassName="library-dialog library-composer-dialog music-dialog"
      backdrop={!saving && !result && (prompt.trim() || progress !== undefined) ? 'static' : true}
      data-bs-theme={theme} aria-labelledby={title} onHide={onClose}>
      <Modal.Header closeButton>
        <Modal.Title id={title}>{result ? 'Music saved' : 'Create music'}</Modal.Title>
      </Modal.Header>
      <Modal.Body key={saving ? 'saving' : result ? 'saved' : 'form'}>
        {result ? <div className="d-grid gap-3">
          <strong role="status">{mediaTitle(result)}</strong>
          <SavedAudio item={result} label="Generated music" />
          {typeof result.metadata?.songText === 'string' && <details>
            <summary>Song text</summary>
            <p className="mt-2" style={{ whiteSpace: 'pre-wrap' }}>{result.metadata.songText}</p>
          </details>}
        </div> : saving ? (
          <div className="music-pending" role="status">
            <Spinner aria-hidden="true" />
            <div>
              <strong>Generating music…</strong>
              <p className="mb-0">You can close this dialog. We’ll notify you when your track is saved in the Media Library.</p>
            </div>
          </div>
        ) : <fieldset className="video-composer-fields" disabled={locked}>
          <MusicModes mode={mode} model={model} onChange={changeMode} />
          <div className="music-options">
            <Form.Group controlId="music-model">
              <Form.Label>Music model</Form.Label>
              <Form.Select value={model.id} onChange={event => {
                const selected = models.find(m => m.id === event.target.value);
                if (selected) {
                  setModel(selected);
                  setFormat(selected.capabilities.formats[0]);
                  setSources({});
                  changeMode('create');
                }
              }}>
                {models.map(m => <option value={m.id} key={m.id}>{m.displayName} · {m.provider[0].toUpperCase() + m.provider.slice(1)}</option>)}
              </Form.Select>
            </Form.Group>
            <Form.Group controlId="music-format">
              <Form.Label>Format</Form.Label>
              <Form.Select value={format} onChange={e => setFormat(e.target.value as MusicFormat)}>
                {caps.formats.map(f => <option key={f} value={f}>{f.toUpperCase()}</option>)}
              </Form.Select>
            </Form.Group>
          </div>
          {mode !== 'create' && <section className="music-source">
            <SavedMediaPicker key={mode} label={mode === 'edit' ? 'Song to edit' : 'Instrumental reference'}
              placeholder={mode === 'edit' ? 'Search editable songs' : 'Search saved audio'}
              descriptionId="music-source-hint"
              options={tracks} selected={source} loading={loading} disabled={locked}
              onSelect={selectSource}
              action={mode === 'reference' && (
                <Button variant="outline-secondary" onClick={() => fileInput.current?.click()}>
                  <UploadOutlined fontSize="small" aria-hidden="true" /> Upload audio
                </Button>
              )} />
            <small id="music-source-hint" aria-live="polite">
              {mode === 'edit' && (noEditableSongs
                ? 'No editable songs yet. Choose New song to create one with this model.'
                : 'Edits save as new tracks. The original stays in your library.')}
              {mode === 'reference' && (
                <>MP3 or WAV · {caps.minReferenceSeconds}–{caps.maxReferenceSeconds} seconds · <span className="text-nowrap">Up to {formatBytes(caps.maxReferenceBytes)}</span></>
              )}
            </small>
            {loadFailed ? <div role="alert">
              Could not load saved audio. <Button variant="link" size="sm" onClick={() => setAttempt(value => value + 1)}>Try again</Button>
            </div> : next && <Button variant="link" size="sm" disabled={loading} onClick={() => setCursor(next)}>Load more audio</Button>}
            {mode === 'reference' && <>
              <input type="file" id="music-upload" ref={fileInput} hidden accept=".mp3,.wav,audio/mpeg,audio/wav" onChange={event => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                input.value = '';
                if (file) void addRecording(file);
              }} />
              {progress !== undefined && <span className="music-progress" role="status">
                <progress aria-label="Upload progress" max={100} value={progress} /> Uploading… {progress}%
              </span>}
              {uploadError && <Alert role="alert" className="mb-0 py-2" variant="danger">{uploadError}</Alert>}
            </>}
            {source && <SavedAudio key={source.id} item={source} label="Selected audio" />}
          </section>}
          <Form.Group controlId="music-prompt">
            <Form.Label>{mode === 'edit' ? 'What should change?' : 'Prompt'}</Form.Label>
            <Form.Control as="textarea" rows={4} maxLength={promptLimit} value={prompt} aria-describedby="music-hint"
              placeholder={examples[mode]}
              onChange={event => setPrompt(event.target.value)} />
            <Form.Text id="music-hint">
              {hints[mode]}
              {prompt.length >= promptLimit - 500 && (
                <strong className="d-block">{promptLimit - prompt.length} characters remaining</strong>
              )}
            </Form.Text>
          </Form.Group>
          <small className="music-notice">
            {mode === 'reference' && 'Uploads are saved to your library. '}Each generation or edit may incur a charge.
          </small>
        </fieldset>}
        {error && <Alert ref={generationAlert} role="alert" className="mt-3 mb-0" variant="danger">{error}</Alert>}
      </Modal.Body>
      <Modal.Footer>
        {result?.metadata?.editable === true && caps.editing && <Button variant="outline-secondary" onClick={() => {
          setSources({ edit: result });
          changeMode('edit');
          setResult(undefined);
          setPrompt('');
        }}>Edit music</Button>}
        {progress !== undefined ? <Button variant="outline-secondary" onClick={() => upload.current?.abort()}>
          Cancel upload
        </Button> : <Button variant={result || saving ? 'primary' : 'outline-secondary'} onClick={onClose}>
          {result ? 'Done' : saving ? 'Continue in background' : 'Close'}
        </Button>}
        {!result && !saving && <Button disabled={locked || !prompt.trim() || (mode !== 'create' && !source)}
          onClick={() => void generate()}>{mode === 'edit' ? 'Generate edit' : 'Generate music'}</Button>}
      </Modal.Footer>
    </Modal>
  );
}
