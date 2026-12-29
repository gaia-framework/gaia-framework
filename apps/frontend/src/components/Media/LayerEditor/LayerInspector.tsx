import { useEffect, useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { FiLink2, FiRotateCcw } from 'react-icons/fi';
import LayerPicker, { layerLabel } from './LayerPicker';
import { canLink, moveLayers, peers, unlinkLayer } from './layerLinks';
import type { Edits, Layer, Scene } from './layerDocument';

type Props = {
  scene: Scene;
  layer: Layer;
  edits: Edits;
  disabled: boolean;
  linking: boolean;
  announcement: string;
  onChoose: (target: number) => void;
  onLinking: (value: boolean) => void;
  onEdit: (next: Edits, key?: string) => void;
  onBlur: () => void;
};

export default function LayerInspector({
  scene, layer, edits, disabled, linking, announcement, onChoose, onLinking, onEdit, onBlur,
}: Readonly<Props>) {
  const id = useId();
  const current = edits[layer.index] ?? {};
  const linked = peers(edits, layer.index).filter(i => i !== layer.index);
  const canStart = scene.layers.some(item => canLink(scene, edits, layer.index, item.index));
  const linkedNames = scene.layers.filter(item => linked.includes(item.index)).map(item => layerLabel(item, edits));
  const x = current.x ?? 0;
  const y = current.y ?? 0;

  function change(field: 'text' | 'color', value: string) {
    const initial = field === 'text' ? layer.text : layer.paint;
    if ((current[field] ?? initial) === value) return;

    onEdit({ ...edits, [layer.index]: { ...current, [field]: value } }, layer.index + field);
  }

  return <fieldset className="layer-controls" aria-label="Layer properties" disabled={disabled} onBlur={onBlur}>
    <div className="layer-selection">
      <div className="layer-heading">
        <strong>{linking ? 'Link with' : 'Layers'} <span>{!linking && scene.layers.length}</span></strong>
        {(linking || canStart) && <Button size="sm" variant="outline-secondary" className="layer-link-toggle"
          aria-pressed={linking} onClick={() => onLinking(!linking)}>
          <FiLink2 aria-hidden="true" /> {linking ? 'Cancel linking' : 'Link layers'}
        </Button>}
      </div>
      {linking && <small className="layer-instruction" role="status">
        Choose another layer to move with <b>{layerLabel(layer, edits)}</b>.
      </small>}
      <LayerPicker scene={scene} edits={edits} selected={layer} linking={linking} onChoose={onChoose} />
      {!linking && linked.length > 0 && <div className="layer-members">
        <span><FiLink2 aria-hidden="true" /> Linked to {linkedNames.join(', ')}</span>
        <Button size="sm" variant="link" onClick={() => onEdit(unlinkLayer(edits, layer.index))}>Unlink layer</Button>
      </div>}
      <span role="status" className="layer-feedback">{announcement}</span>
    </div>

    {!linking && <div className="layer-properties">
      {layer.text !== undefined && <Form.Group controlId={id + '-text'}>
        <Form.Label>Text</Form.Label>
        <Form.Control maxLength={4000} value={current.text ?? layer.text} onChange={event => change('text', event.target.value)} />
      </Form.Group>}
      {layer.paintAttribute && <Form.Group controlId={id + '-color'}>
        <Form.Label>{layer.paintAttribute === 'stroke' ? 'Stroke color' : 'Fill color'}</Form.Label>
        <LayerColor key={layer.index} value={current.color ?? toHex(layer.paint)} onChange={color => change('color', color)} />
      </Form.Group>}
      <div className="layer-position">
        <div className="layer-heading">
          <strong>Position</strong>
          <Button size="sm" variant="link" disabled={x === 0 && y === 0} aria-label="Reset position"
            title="Reset position and move linked layers by the same amount"
            onClick={() => onEdit(moveLayers(scene, edits, layer.index, -x, -y, true))}>
            <FiRotateCcw aria-hidden="true" /> Reset
          </Button>
        </div>
        {(['x', 'y'] as const).map(axis => (
          <OffsetField key={layer.index + axis} id={id + axis} axis={axis} value={current[axis] ?? 0}
            onChange={value => {
              const delta = value - (current[axis] ?? 0);
              if (delta) onEdit(moveLayers(scene, edits, layer.index, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0, true), layer.index + axis);
            }} />
        ))}
      </div>
    </div>}
  </fieldset>;
}

function OffsetField({ id, axis, value, onChange }: Readonly<{
  id: string; axis: 'x' | 'y'; value: number; onChange: (value: number) => void;
}>) {
  const [input, setInput] = useState<string>();
  const display = String(Number(value.toFixed(1)));

  return <Form.Group controlId={id}>
    <Form.Label>{axis.toUpperCase()} offset</Form.Label>
    <Form.Control type="number" step="any" value={input ?? display}
      onChange={event => {
        const raw = event.currentTarget.value;
        setInput(raw);
        if (raw && Number.isFinite(Number(raw))) onChange(Number(raw));
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={() => setInput(undefined)} />
  </Form.Group>;
}

function LayerColor({ value, onChange }: Readonly<{ value: string; onChange: (value: string) => void }>) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  return <div className="layer-color">
    <Form.Control type="color" value={value} title="Choose color" onInput={e => onChange((e.currentTarget as HTMLInputElement).value)} />
    <input type="text" aria-label="Hex color" className="form-control" value={hex} maxLength={7} spellCheck={false}
      onBlur={() => setHex(value)} onChange={e => {
        const next = e.target.value;
        setHex(next);
        if (/^#[0-9a-f]{6}$/i.test(next)) onChange(next);
      }} />
  </div>;
}

function toHex(value?: string) {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx || !value) return '#000000';
  ctx.fillStyle = value;
  return /^#[a-f0-9]{6}$/i.test(ctx.fillStyle) ? ctx.fillStyle : '#000000';
}
