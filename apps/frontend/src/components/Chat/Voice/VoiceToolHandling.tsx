import { useId } from 'react';
import { Form } from 'react-bootstrap';
import type { VoiceDelegationMode } from '@gaia-framework/browser-sdk';

const labels = { client: 'GAIA (Client)', responses: 'OpenAI Responses' };

interface Props {
  value?: VoiceDelegationMode;
  inherited?: VoiceDelegationMode;
  disabled: boolean;
  onChange: (mode: VoiceDelegationMode | undefined) => void;
}

export function VoiceToolHandling({ value, inherited, disabled, onChange }: Props) {
  const id = useId();

  return <details className="mt-2">
    <summary>Advanced</summary>
    <Form.Group className="mt-2" controlId={id}>
      <Form.Label>Tool handling</Form.Label>
      <Form.Select size="sm" value={value ?? ''} disabled={disabled}
        onChange={event => {
          const mode = event.target.value;
          onChange(mode === 'client' || mode === 'responses' ? mode : undefined);
        }}>
        <option value="">Use assistant default{inherited && ` · ${labels[inherited]}`}</option>
        <option value="client">{labels.client}</option>
        <option value="responses">{labels.responses}</option>
      </Form.Select>
    </Form.Group>
  </details>;
}
