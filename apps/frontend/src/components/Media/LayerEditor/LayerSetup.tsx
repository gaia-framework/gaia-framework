import { useId, useState } from 'react';
import { Button, Form, Spinner } from 'react-bootstrap';
import type { ImageGenerationModelInfo } from '@gaia-framework/browser-sdk';
import type { LayerRequest } from '../../../services/MediaService';

type Props = {
  models: ImageGenerationModelInfo[];
  busy: string;
  disabled: boolean;
  onPrepare: (options: LayerRequest) => void;
};

export default function LayerSetup({ models, busy, disabled, onPrepare }: Readonly<Props>) {
  const id = useId();
  const [selected, setSelected] = useState(models[0]?.id);
  const [prompt, setPrompt] = useState('');
  const [editableText, setEditableText] = useState(true);
  const model = models.find(item => item.id === selected) ?? models[0];
  const mode = model?.capabilities?.layerization;
  const help = {
    design: 'Separate objects and the background so you can move them independently.',
    text: 'Extract editable text over a single background. Fonts and placement can change.',
    original: 'Recreate editable layers with the original model. Textures and lighting can change.',
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || busy || !model) return;
    const options: LayerRequest = mode ? { model: model.id } : {};
    if (mode === 'design') {
      options.editableText = editableText;
      if (prompt.trim()) options.prompt = prompt.trim();
    }
    onPrepare(options);
  }

  return <Form className="layer-setup" onSubmit={submit}>
    <fieldset className="layer-controls" disabled={Boolean(busy) || disabled}>
      <Form.Group controlId={id + '-model'}>
        <Form.Label>Layer model</Form.Label>
        <Form.Select value={model?.id} onChange={e => setSelected(e.currentTarget.value)}>
          {models.map(item => <option key={item.id} value={item.id}>
            {item.displayName}{item.capabilities?.layerization === 'text' && ' · Text only'}
            {!item.capabilities?.layerization && ' · ' + item.provider}
          </option>)}
        </Form.Select>
        <Form.Text>{help[mode ?? 'original']}</Form.Text>
      </Form.Group>
      {mode === 'design' && <>
        <Form.Group controlId={id + '-prompt'}>
          <Form.Label>Layer instructions <span className="fw-normal text-body-secondary">(optional)</span></Form.Label>
          <Form.Control as="textarea" rows={3} maxLength={1000} value={prompt}
            placeholder="Keep the boat and its shadow together."
            onChange={e => setPrompt(e.currentTarget.value)} />
        </Form.Group>
        <div>
          <Form.Check id={id + '-text'} label="Make detected text editable" checked={editableText}
            aria-describedby={id + '-help'} onChange={e => setEditableText(e.currentTarget.checked)} />
          <Form.Text id={id + '-help'}>{editableText
            ? 'Some lettering may stay in the artwork.'
            : 'Lettering stays in the artwork.'}</Form.Text>
        </div>
      </>}
      <small className="layer-disclosure">Sends a copy to {model?.provider}. Charges may apply.</small>
      <Button type="submit" disabled={!model}>{busy ? <><Spinner size="sm" /> {busy}…</> : 'Prepare layers'}</Button>
    </fieldset>
  </Form>;
}
