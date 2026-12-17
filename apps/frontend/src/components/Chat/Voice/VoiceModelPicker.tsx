import { useId } from 'react';
import { Form } from 'react-bootstrap';
import { speechProviderName } from '../../../utils/speechProviderName';
import type { useVoiceSelection } from '../../../hooks/voice/useVoiceSelection';

export function VoiceModelPicker({ selection, disabled, labelled = false, className }: {
  selection: ReturnType<typeof useVoiceSelection>; disabled: boolean; labelled?: boolean; className?: string;
}) {
  const id = useId();
  const voiceOnly = selection.model?.id === 'familiar:familiar-1';
  const modelPicker = <Form.Select id={`${id}-model`} size="sm" aria-label="Voice model" value={selection.model?.id ?? ''}
      aria-describedby={voiceOnly ? `${id}-availability` : undefined}
      disabled={disabled || selection.loading} onChange={event => selection.selectModel(event.target.value)}>
      {!selection.model && <option value="">Select a voice model</option>}
      {selection.models.map(model => <option key={model.id} value={model.id}>
        {model.displayName}{!model.displayName.toLowerCase().includes(model.provider.toLowerCase()) &&
          (model.provider === 'azure' ? ' (Azure)' : ' · ' + speechProviderName(model.provider))}
      </option>)}
    </Form.Select>;
  const voicePicker = <Form.Select id={`${id}-voice`} size="sm" aria-label="Voice" value={selection.voice?.id ?? ''}
      disabled={disabled || !selection.model} onChange={event => selection.selectVoice(event.target.value)}>
      {selection.model?.voices.map(voice => <option key={voice.id} value={voice.id}>
        {voice.displayName}{voice.tone ? ` · ${voice.tone}` : ''}
      </option>)}
    </Form.Select>;
  const availability = voiceOnly && <Form.Text id={`${id}-availability`} className="w-100 order-last mt-0 text-reset opacity-75"
    style={{ gridColumn: '1 / -1' }}>
    <strong>Voice only.</strong> Calls last up to 5 minutes. Tools and transcripts are unavailable.
  </Form.Text>;

  if (!labelled) return <>{modelPicker}{voicePicker}{availability}</>;
  return <div className={className ?? 'd-flex flex-column gap-3'}>
    <Form.Group><Form.Label htmlFor={`${id}-model`}>Voice model</Form.Label>{modelPicker}</Form.Group>
    <Form.Group><Form.Label htmlFor={`${id}-voice`}>Voice</Form.Label>{voicePicker}</Form.Group>
    {availability}
  </div>;
}
