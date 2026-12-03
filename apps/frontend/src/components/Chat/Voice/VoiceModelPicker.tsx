import { useId } from 'react';
import { Form } from 'react-bootstrap';
import type { useVoiceSelection } from '../../../hooks/voice/useVoiceSelection';

export function VoiceModelPicker({ selection, disabled, labelled = false, className }: {
  selection: ReturnType<typeof useVoiceSelection>; disabled: boolean; labelled?: boolean; className?: string;
}) {
  const id = useId();
  const modelPicker = <Form.Select id={`${id}-model`} size="sm" aria-label="Voice model" value={selection.model?.id ?? ''}
      disabled={disabled || selection.loading} onChange={event => selection.selectModel(event.target.value)}>
      {!selection.model && <option value="">Select a voice model</option>}
      {selection.models.map(model => <option key={model.id} value={model.id}>
        {model.displayName} · {model.provider}
      </option>)}
    </Form.Select>;
  const voicePicker = <Form.Select id={`${id}-voice`} size="sm" aria-label="Voice" value={selection.voice?.id ?? ''}
      disabled={disabled || !selection.model} onChange={event => selection.selectVoice(event.target.value)}>
      {selection.model?.voices.map(voice => <option key={voice.id} value={voice.id}>
        {voice.displayName}{voice.tone ? ` · ${voice.tone}` : ''}
      </option>)}
    </Form.Select>;
  if (!labelled) return <>{modelPicker}{voicePicker}</>;
  return <div className={className ?? 'd-flex flex-column gap-3'}>
    <Form.Group><Form.Label htmlFor={`${id}-model`}>Voice model</Form.Label>{modelPicker}</Form.Group>
    <Form.Group><Form.Label htmlFor={`${id}-voice`}>Voice</Form.Label>{voicePicker}</Form.Group>
  </div>;
}
