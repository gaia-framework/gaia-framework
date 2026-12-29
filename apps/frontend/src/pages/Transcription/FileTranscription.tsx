import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import type { TranscriptionCapabilities, TranscriptionContext, TranscriptionResult } from '@gaia-framework/browser-sdk';
import UploadFileOutlinedIcon from '@mui/icons-material/UploadFileOutlined';
import MicNoneOutlinedIcon from '@mui/icons-material/MicNoneOutlined';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { useServices } from '../../hooks/useServices';
import { normalizedContext, TranscriptionContextControls, TranscriptActions, TranscriptPanel, formatTranscriptSegments } from './TranscriptionControls';
import { speechProviderName } from '../../utils/speechProviderName';

export function FileTranscription({ capabilities }: Readonly<{ capabilities: TranscriptionCapabilities }>) {
  const { speechService } = useServices();
  const providers = capabilities.providers.filter(provider => provider.models.some(model => model.modes.includes('file')));
  const allModels = providers.filter(provider => provider.configured).flatMap(provider => provider.models.filter(model => model.modes.includes('file')));
  const [modelId, setModelId] = useState(() => {
    const saved = localStorage.getItem('gaia.transcription.file.model');
    return allModels.find(model => model.id === saved)?.id
      ?? allModels.find(model => model.id === capabilities.defaults.file)?.id
      ?? '';
  });
  const model = allModels.find(candidate => candidate.id === modelId);
  const providerId = modelId.split('/')[0];
  const [context, setContext] = useState<TranscriptionContext>({});
  const [stream, setStream] = useState(false);
  const [file, setFile] = useState<File>();
  const [result, setResult] = useState<TranscriptionResult>({ text: '' });
  const [status, setStatus] = useState('Ready');
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [startingRecording, setStartingRecording] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const media = useRef<MediaStream | null>(null);
  const recordTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const busy = status === 'Transcribing';
  const requiresCompletedFile =
    !!model?.annotationsRequireCompletedFile && !!(context.diarization || context.timestamps);
  const streamOutput = stream && !requiresCompletedFile;
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false; abort.current?.abort(); clearTimeout(recordTimer.current);
    if (recorder.current?.state === 'recording') recorder.current.stop();
    media.current?.getTracks().forEach(track => track.stop());
  }; }, []);

  const selectModel = (id: string) => { setModelId(id); localStorage.setItem('gaia.transcription.file.model', id); setContext({}); setStream(false); };
  const acceptFile = (chosen?: File) => {
    if (!chosen) return;
    if (chosen.size > (model?.maxUploadBytes ?? 26_214_400)) { setError('This file exceeds the selected model upload limit.'); return; }
    setFile(chosen); setError('');
  };
  const record = async () => {
    if (startingRecording || recording) return;
    setStartingRecording(true);
    setError('');
    try {
      const audio = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { audio.getTracks().forEach(track => track.stop()); return; }
      media.current = audio;
      const mime = ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      const capture = new MediaRecorder(audio, mime ? { mimeType: mime } : undefined);
      recorder.current = capture; const chunks: Blob[] = []; let bytes = 0;
      const limit = model?.maxUploadBytes ?? 26_214_400;
      capture.ondataavailable = event => {
        bytes += event.data.size;
        if (bytes <= limit) chunks.push(event.data);
        else if (capture.state === 'recording') capture.stop();
      };
      capture.onstop = () => {
        clearTimeout(recordTimer.current); audio.getTracks().forEach(track => track.stop());
        if (!mounted.current) return;
        setRecording(false);
        if (bytes > limit) {
          setFile(undefined);
          setError('This recording exceeds the selected model upload limit. Record a shorter clip.');
          return;
        }
        setFile(new File(chunks, capture.mimeType.includes('mp4') ? 'recording.m4a' : 'recording.webm', { type: capture.mimeType }));
      };
      capture.start(1000); setRecording(true);
      recordTimer.current = setTimeout(() => { if (capture.state === 'recording') capture.stop(); }, 60_000);
    } catch {
      media.current?.getTracks().forEach(track => track.stop());
      if (mounted.current) setError('Microphone recording could not start. Check browser permissions.');
    } finally { if (mounted.current) setStartingRecording(false); }
  };
  const transcribe = async () => {
    if (!file || !model) return;
    const controller = new AbortController(); abort.current = controller;
    setStatus('Transcribing'); setError(''); setResult({ text: '' });
    const options = { platform: providerId, model: model.id, ...normalizedContext(context), signal: controller.signal };
    try {
      if (streamOutput) {
        for await (const event of speechService.streamTranscription(file, options)) {
          if (event.type === 'transcript.delta') setResult(previous => ({ text: previous.text + event.delta }));
          else setResult(event.result);
        }
      } else setResult(await speechService.transcribe(file, options));
      if (mounted.current) setStatus('Completed');
    } catch (cause) {
      if (!mounted.current) return;
      setStatus(controller.signal.aborted ? 'Cancelled (output incomplete)' : 'Failed');
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Transcription failed.');
    }
  };
  const controlsDisabled = busy || recording || startingRecording;
  return <section aria-label="File transcription" className="transcription-workspace">
    <div className="transcription-panel transcription-setup">
    <header className="transcription-section-heading"><span className="transcription-eyebrow">FILE TRANSCRIPTION</span><h2>Start with your audio</h2><p>Upload a recording or capture a quick voice note.</p></header>
    <div className="transcription-controls">
      <Form.Group controlId="file-provider"><Form.Label>Provider</Form.Label><Form.Select disabled={controlsDisabled} value={providerId} onChange={event => selectModel(allModels.find(candidate => candidate.id.startsWith(`${event.target.value}/`))?.id ?? '')}>
        {!providerId && <option value="" disabled>Choose a provider</option>}
        {providers.map(provider => <option key={provider.id} value={provider.id} disabled={!provider.configured}>{speechProviderName(provider.id)}{!provider.configured ? ' (not configured)' : ''}</option>)}
      </Form.Select></Form.Group>
      <Form.Group controlId="file-model">
        <Form.Label>Model</Form.Label>
        <Form.Select disabled={controlsDisabled || !providerId} value={modelId} onChange={event => selectModel(event.target.value)}>
          {!modelId && <option value="" disabled>Choose a model</option>}
          {allModels.filter(candidate => candidate.id.startsWith(`${providerId}/`)).map(candidate => (
            <option key={candidate.id} value={candidate.id}>{candidate.displayName}</option>
          ))}
        </Form.Select>
      </Form.Group>
      {model?.modes.includes('file-stream') && (
        <Form.Group controlId="file-output">
          <Form.Label>Output</Form.Label>
          <Form.Select
            aria-describedby="file-output-help"
            disabled={busy || requiresCompletedFile}
            value={streamOutput ? 'stream' : 'final'}
            onChange={event => setStream(event.target.value === 'stream')}
          >
            <option value="final">Show when complete</option>
            <option value="stream">Show text as it processes</option>
          </Form.Select>
          <p id="file-output-help" className="transcription-helper">
            {requiresCompletedFile
              ? 'This model returns speaker labels and timestamps with completed file output.'
              : streamOutput
                ? 'Text appears progressively as the uploaded file is processed. Short recordings may appear all at once. This is not live microphone capture.'
                : 'Wait for the complete transcript, then show it all at once. Both modes transcribe the same uploaded recording.'}
          </p>
        </Form.Group>
      )}
    </div>
    <div className={`transcription-drop${file ? ' has-file' : ''}`} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (!controlsDisabled) acceptFile(event.dataTransfer.files[0]); }}>
      <UploadFileOutlinedIcon className="transcription-upload-icon" />
      <Form.Group controlId="transcription-file"><Form.Label>Upload or drop an audio file</Form.Label><Form.Control type="file" accept={model?.formats.map(format => `.${format}`).join(',')} disabled={controlsDisabled} onChange={event => acceptFile((event.target as HTMLInputElement).files?.[0])} /></Form.Group>
      <p className="transcription-helper">
        {model ? [
          model.formats.join(', '),
          model.maxUploadBytes && `up to ${(model.maxUploadBytes / 1_000_000).toLocaleString(undefined, { maximumSignificantDigits: 4 })} MB`,
        ].filter(Boolean).join(' · ') : 'Choose a provider to see supported file formats.'}
      </p>
      {providerId === 'cohere' && <p className="transcription-helper">GAIA converts WebM, MP4 and M4A recordings to WAV. The upload limit also applies after conversion.</p>}
      {providerId === 'meta' && <p className="transcription-helper">GAIA converts supported recordings to mono 24 kHz WAV before sending them to Meta.</p>}
      {model?.maxAudioSeconds && <p className="transcription-helper">Provider duration ceiling: {Math.floor(((context.diarization || context.timestamps ? model.maxAnnotatedAudioSeconds : model.maxAudioSeconds) ?? model.maxAudioSeconds) / 60)} minutes. GAIA's upload size and request timeout still apply.</p>}
      {file && <p className="transcription-selected-file">{file.name}<span>{Math.ceil(file.size / 1024)} KB</span></p>}
    </div>
    <div className="transcription-record-row"><Button variant={recording ? 'outline-danger' : 'outline-secondary'} disabled={busy || startingRecording} aria-label={startingRecording ? 'Waiting for microphone' : recording ? 'Finish recording' : 'Record audio (up to 60 seconds)'} onClick={() => recording ? recorder.current?.stop() : void record()}><MicNoneOutlinedIcon />{startingRecording ? 'Waiting for microphone…' : recording ? 'Finish recording' : 'Record audio'}</Button><span className="transcription-helper">Up to 60 seconds</span></div>
    <TranscriptionContextControls model={model} value={context} change={setContext} disabled={controlsDisabled} />
    <div className="transcription-run-actions"><Button disabled={!file || !model || controlsDisabled} onClick={() => void transcribe()}>{busy ? <Spinner size="sm" /> : <ArrowForwardIcon />}Transcribe</Button>{busy && <Button variant="outline-danger" onClick={() => abort.current?.abort()}>Cancel</Button>}</div>
    {error && <Alert variant="danger" role="alert">{error}</Alert>}
    </div>
    <TranscriptPanel text={result.segments ? formatTranscriptSegments(result.segments) : result.text} label="File transcript" status={recording ? 'Recording' : status} emptyTitle="Your transcript starts here" emptyDescription="Choose an audio file, then select Transcribe. Your text will appear here, ready to copy or download."
      actions={<TranscriptActions text={result.segments ? formatTranscriptSegments(result.segments) : result.text} data={result} disabled={busy} clear={() => { setResult({ text: '' }); setError(''); setStatus('Ready'); }} />}>
      {!!result.languages?.length && <p className="transcription-language">Detected languages: {result.languages.map(language => language.code).join(', ')}</p>}
      {!!result.words?.length && <TranscriptAnnotations words={result.words} />}
    </TranscriptPanel>
  </section>;
}

function TranscriptAnnotations({ words }: Readonly<{ words: NonNullable<TranscriptionResult['words']> }>) {
  const [showTimings, setShowTimings] = useState(true);
  const hasTimes = words.some(word => word.startSeconds !== undefined || word.endSeconds !== undefined);
  const hasSpeakers = words.some(word => !!word.speaker);
  if (!hasTimes && !hasSpeakers) return null;

  const timed = hasTimes && (!hasSpeakers || showTimings);
  const groups: { speaker?: string; words: typeof words }[] = [];
  for (const word of words) {
    if (!groups.length || groups[groups.length - 1].speaker !== word.speaker) {
      groups.push({ speaker: word.speaker, words: [] });
    }
    groups[groups.length - 1].words.push(word);
  }

  return (
    <details className="transcription-context-disclosure transcript-annotations" open>
      <summary>{hasSpeakers ? 'Speaker details' : 'Word timings'}</summary>
      {hasSpeakers && hasTimes && (
        <Form.Check id="show-word-timings" label="Show word timings" checked={showTimings}
          onChange={event => setShowTimings(event.target.checked)} />
      )}
      {timed && <p className="transcription-helper">Times are in seconds from the start of the recording.</p>}
      {groups.map((group, index) => (
        <div className="transcript-word-group" key={index}>
          {hasSpeakers && <strong>{group.speaker || 'Unidentified speaker'}</strong>}
          {timed ? (
            <div className="transcript-timed-words">
              {group.words.map((word, wordIndex) => (
                <span className="transcript-timed-word" key={wordIndex}>
                  <span>{word.text}</span>
                  <WordTime start={word.startSeconds} end={word.endSeconds} />
                </span>
              ))}
            </div>
          ) : <p>{group.words.map(word => word.text).join(' ')}</p>}
        </div>
      ))}
    </details>
  );
}

function WordTime({ start, end }: Readonly<{ start?: number; end?: number }>) {
  if (start === undefined && end === undefined) return null;

  let label: string;
  if (start !== undefined && end !== undefined) label = `${start.toFixed(2)}\u2013${end.toFixed(2)} s`;
  else if (start !== undefined) label = `from ${start.toFixed(2)} s`;
  else label = `to ${end!.toFixed(2)} s`;

  return <small className="transcript-word-time">{label}</small>;
}
