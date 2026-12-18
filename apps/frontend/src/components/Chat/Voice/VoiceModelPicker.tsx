import { useId } from 'react';
import { Button, Form } from 'react-bootstrap';
import { speechProviderName } from '../../../utils/speechProviderName';
import type { useVoiceSelection } from '../../../hooks/voice/useVoiceSelection';

type Selection = ReturnType<typeof useVoiceSelection>;

function CatalogNotice({ selection, onRetry }: { selection: Selection; onRetry: () => void }) {
  const { loading, model, voice, error } = selection;
  if (loading) return <span className="small" style={{ gridColumn: '1 / -1' }} role="status">Loading voice models…</span>;
  if (model && voice && !error) return null;

  const unavailable = model
    ? 'No voices are available for this model. Choose another model or retry.'
    : 'No voice models available.';
  return <div className="d-flex align-items-center justify-content-between gap-2 small" style={{ gridColumn: '1 / -1' }}>
    <span role="alert">{error ?? unavailable}{error && model && voice && ' Showing the last available selection.'}</span>
    <Button type="button" size="sm" variant="link" className="text-reset flex-shrink-0"
      aria-label="Retry loading models" onClick={onRetry}>
      Retry
    </Button>
  </div>;
}

export function VoiceModelPicker({ selection, disabled, labelled = false, className, onRetry }: {
  selection: Selection; disabled: boolean; labelled?: boolean; className?: string; onRetry?: () => void;
}) {
  const id = useId();
  const placeholder = selection.loading ? 'Loading…' : 'Unavailable';
  const voiceOnly = selection.model?.id === 'familiar:familiar-1';
  const capabilities = selection.model?.capabilities;
  const hasVideo = capabilities?.continuousVideo === true;
  const modelPicker = <Form.Select id={`${id}-model`} size="sm" aria-label="Voice model" value={selection.model?.id ?? ''}
      aria-describedby={voiceOnly || hasVideo ? `${id}-availability` : undefined}
      disabled={disabled || selection.loading || !selection.models.length} onChange={event => selection.selectModel(event.target.value)}>
      {!selection.model && <option value="">{placeholder}</option>}
      {selection.models.map(model => <option key={model.id} value={model.id}>
        {model.displayName}{!model.displayName.toLowerCase().includes(model.provider.toLowerCase()) &&
          (model.provider === 'azure' ? ' (Azure)' : ' · ' + speechProviderName(model.provider))}
      </option>)}
    </Form.Select>;
  const voicePicker = <Form.Select id={`${id}-voice`} size="sm" aria-label="Voice" value={selection.voice?.id ?? ''}
      disabled={disabled || selection.loading || !selection.model?.voices.length} onChange={event => selection.selectVoice(event.target.value)}>
      {!selection.voice && <option value="">{placeholder}</option>}
      {selection.model?.voices.map(voice => <option key={voice.id} value={voice.id}>
        {voice.displayName}{voice.tone ? ` · ${voice.tone}` : ''}
      </option>)}
    </Form.Select>;
  const availability = (voiceOnly || hasVideo) && <Form.Text id={`${id}-availability`} className="voice-model-hint" aria-live="polite">
    {voiceOnly && <><strong>Voice only.</strong> Calls last up to 5 minutes. Tools and transcripts are unavailable.</>}
    {hasVideo && <>
      {capabilities.textContext ? 'You can type or attach images.' : 'Talk while the model replies. Voice or live video only.'}
      {' '}To use a camera, choose <strong>Share video</strong> after connecting.
    </>}
  </Form.Text>;

  if (!labelled) return <>{modelPicker}{voicePicker}{availability}</>;
  return <div className={className ?? 'd-flex flex-column gap-3'}>
    <Form.Group><Form.Label htmlFor={`${id}-model`}>Voice model</Form.Label>{modelPicker}</Form.Group>
    <Form.Group><Form.Label htmlFor={`${id}-voice`}>Voice</Form.Label>{voicePicker}</Form.Group>
    {availability}
    {!disabled && onRetry && <CatalogNotice selection={selection} onRetry={onRetry} />}
  </div>;
}
