import { useState } from 'react';
import { Alert, Button, Form } from 'react-bootstrap';
import type { TranscriptionCapabilities, TranscriptionContext, TranscriptionDelay } from '@gaia-framework/browser-sdk';
import MicNoneOutlinedIcon from '@mui/icons-material/MicNoneOutlined';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { useLiveTranscription } from '../../hooks/useLiveTranscription';
import { normalizedContext, TranscriptionContextControls, TranscriptActions, TranscriptPanel, formatTranscriptSegments } from './TranscriptionControls';
import { speechProviderName } from '../../utils/speechProviderName';

export function LiveTranscription({ capabilities }: Readonly<{ capabilities: TranscriptionCapabilities }>) {
  const models = capabilities.providers.filter(provider => provider.configured).flatMap(provider => provider.models.filter(model => model.modes.includes('live')).map(model => ({ ...model, providerId: provider.id })));
  const [modelId, setModelId] = useState(() => {
    const saved = localStorage.getItem('gaia.transcription.live.model');
    return models.find(model => model.id === saved)?.id
      ?? models.find(model => model.id === capabilities.defaults.live)?.id
      ?? '';
  });
  const model = models.find(candidate => candidate.id === modelId);
  const gemini = model?.providerId === 'google' || model?.providerId === 'vertex';
  const [context, setContext] = useState<TranscriptionContext>({});
  const [delay, setDelay] = useState<TranscriptionDelay>('low');
  const [turnPreference, setTurnPreference] = useState<'server_vad' | 'manual'>('server_vad');
  const turn = model?.turnDetections?.includes(turnPreference) ? turnPreference : model?.turnDetections?.[0] ?? 'manual';
  const [source, setSource] = useState('microphone');
  const [file, setFile] = useState<File>();
  const live = useLiveTranscription();
  const finalText = formatTranscriptSegments(live.items.filter(item => item.final));
  const partial = live.items.filter(item => !item.final).map(item => item.text).filter(Boolean).join('\n');
  const sessionMs = Math.min(model?.maxSessionMs ?? capabilities.limits.sessionMs, capabilities.limits.sessionMs);
  return <section aria-label="Live transcription" className="transcription-workspace">
    <div className="transcription-panel transcription-setup">
    <header className="transcription-section-heading"><span className="transcription-eyebrow">LIVE TRANSCRIPTION</span><h2>Capture the moment</h2><p>Turn speech into text as your audio arrives.</p></header>
    <div className="transcription-controls transcription-live-controls">
      <Form.Group controlId="live-model" className="transcription-full-width"><Form.Label>Transcription model</Form.Label><Form.Select aria-describedby="live-model-help" value={modelId} disabled={live.active} onChange={event => { setModelId(event.target.value); localStorage.setItem('gaia.transcription.live.model', event.target.value); setContext({}); }}>
        {!modelId && <option value="" disabled>Choose a transcription model</option>}
        {models.map(candidate => <option key={candidate.id} value={candidate.id}>{speechProviderName(candidate.providerId)} · {candidate.displayName}</option>)}
      </Form.Select><p id="live-model-help" className="transcription-helper">{model?.liveBehavior === 'committed-turn' ? 'Transcribes after each phrase ends. A pause can end it automatically, or you can select Commit turn. Text may then arrive progressively.' : modelId.startsWith('meta/') ? 'Shows replaceable partial text while you speak. Turns end automatically; Stop and finalize ends the session. Meta has no per-turn Commit.' : 'Shows partial text while you speak, before a turn ends. Commit turn finalizes a segment; Stop and finalize finishes the session.'}</p></Form.Group>
      {model?.delays && <Form.Group controlId="live-delay"><Form.Label>Transcription delay</Form.Label><Form.Select disabled={live.active} value={delay} onChange={event => setDelay(event.target.value as TranscriptionDelay)}>{model.delays.map(value => <option key={value}>{value}</option>)}</Form.Select></Form.Group>}
      <Form.Group controlId="live-turns" className="transcription-full-width"><Form.Label>Turn boundaries</Form.Label><Form.Select aria-describedby="live-turn-help" disabled={live.active} value={turn} onChange={event => setTurnPreference(event.target.value as typeof turn)}>{(model?.turnDetections ?? ['manual']).map(value => <option key={value} value={value}>{value === 'server_vad' ? 'Automatic — when you pause' : 'Manual — use Commit turn'}</option>)}</Form.Select><p id="live-turn-help" className="transcription-helper">{turn === 'server_vad' ? 'Voice activity detection ends each phrase after a pause. No Commit button needed.' : 'A turn is a segment of your recording, not a chat reply. Commit ends that segment and keeps listening.'}</p></Form.Group>
      <Form.Group controlId="live-source" className="transcription-full-width"><Form.Label>Audio source</Form.Label><Form.Select disabled={live.active} value={source} onChange={event => setSource(event.target.value)}><option value="microphone">Microphone</option><option value="replay">Replay audio file as live input</option></Form.Select></Form.Group>
    </div>
    {source === 'replay' && <Form.Group controlId="live-replay" className="transcription-replay"><Form.Label>Replay audio file (sent at real-time pace)</Form.Label><Form.Control type="file" accept="audio/*" disabled={live.active} onChange={event => setFile((event.target as HTMLInputElement).files?.[0])} /><p className="transcription-helper">Finalizes automatically at the end. No speaker playback.</p></Form.Group>}
    <div className="transcription-input-level">
      <label htmlFor="transcription-input-meter">Input level <span>{live.status === 'Listening' ? 'Live' : 'Inactive'}</span></label>
      <meter id="transcription-input-meter" aria-label="Input level" min="0" max="100" value={live.status === 'Listening' ? live.input?.level ?? 0 : 0} aria-describedby="transcription-input-help" />
      <p id="transcription-input-help" className="transcription-helper" aria-live="polite">{live.status === 'Listening' && live.elapsed >= 5 && !live.input?.hasSignal
        ? 'No audio signal detected yet. Check your microphone mute, input selection, or replay file.'
        : 'Shows audio level, not speech detection. A low level alone does not mean your microphone is muted.'}</p>
    </div>
    <TranscriptionContextControls model={model} value={context} change={setContext} disabled={live.active} />
    {gemini && <div className="transcription-info"><InfoOutlinedIcon /><p>Stop keeps finalized speech and waits for unfinished segments. If no final transcript is confirmed within {capabilities.limits.finalizationMs / 1000} seconds, received text remains available to copy or download.</p></div>}
    {model?.delays && <div className="transcription-info"><InfoOutlinedIcon /><p>Lower delay favors earlier text; higher delay gives the model more audio context. GPT Live Transcribe uses manual boundaries here. For automatic phrase endings, choose GPT Transcribe.</p></div>}
    <div className="transcription-run-actions">
      {!live.active && <Button disabled={!model || (source === 'replay' && !file)} onClick={() => void live.start({ model: modelId, ...normalizedContext(context), turnDetection: turn, ...(model?.delays && { delay }) }, source === 'replay' ? file : undefined)}><MicNoneOutlinedIcon />Start</Button>}
      {live.active && <Button disabled={live.status !== 'Listening'} onClick={() => void live.stop()}><StopRoundedIcon />Stop and finalize</Button>}
      {turn === 'manual' && live.active && <Button variant="outline-secondary" disabled={live.status !== 'Listening'} onClick={live.commit}><CheckRoundedIcon />Commit turn</Button>}
      {live.active && <Button variant="outline-danger" onClick={live.cancel}>Cancel</Button>}
    </div>
    {live.error && <Alert variant="danger">{live.error}</Alert>}
    {live.active && live.elapsed * 1000 >= sessionMs - 30000 && <Alert variant="warning">Session limit approaching. Stop and finalize now to preserve the remaining speech.</Alert>}
    <div className="transcription-limits"><span>{sessionMs / 60_000} min session</span><span>{capabilities.limits.idleMs / 1000}s idle limit</span><span>{capabilities.limits.finalizationMs / 1000}s finalization</span><span>PCM16 · Mono · 24 kHz{gemini && ' → Google 16 kHz'}</span></div>
    </div>
    <div className="transcription-result-column">
      <div className="transcription-metrics"><div><span>Session time</span><strong>{Math.floor(live.elapsed / 60).toString().padStart(2, '0')}:{(live.elapsed % 60).toString().padStart(2, '0')}</strong></div><div><span>First text</span><strong>{live.latency === undefined ? '—' : `${(live.latency / 1000).toFixed(2)} s`}</strong></div><div><span>Finalized turns</span><strong>{live.items.filter(item => item.final).length}</strong></div></div>
      <TranscriptPanel title="Live transcript" text={finalText} label="Finalized transcript" status={live.status} emptyTitle="Ready when you are" emptyDescription="Start your microphone or replay an audio file. Finalized turns will appear here."
        actions={<TranscriptActions text={finalText} data={{ status: live.status, items: live.items }} clear={live.clear} disabled={live.active} />}>
        <div className={`transcription-partial${partial ? ' has-text' : ''}`}><h3><span aria-hidden="true" />In progress</h3><pre aria-label="Partial transcript" aria-live="polite">{partial || (live.status === 'Completed' ? 'All received turns are finalized.' : 'Live text will appear here as you speak.')}</pre></div>
      </TranscriptPanel>
      <details className="transcription-diagnostics"><summary>Session diagnostics <span>Last 40 events</span></summary><p>No audio or transcript content is included.</p>{live.events.length ? <ul>{live.events.map((event, index) => <li key={index}>{event}</li>)}</ul> : <p>No events yet. Start a session to view connection activity.</p>}</details>
    </div>
  </section>;
}
