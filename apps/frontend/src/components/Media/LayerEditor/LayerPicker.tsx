import { useEffect, useId, useRef } from 'react';
import { Form } from 'react-bootstrap';
import { FiCheck, FiImage, FiLayers, FiLink2, FiType } from 'react-icons/fi';
import type { Edits, Layer, Scene } from './layerDocument';
import { canLink } from './layerLinks';

export function layerLabel(layer: Layer, edits: Edits) {
  const label = edits[layer.index]?.text?.trim() || layer.label;
  if (layer.text !== undefined) return label;
  return label.replace(/^(artwork|background|shape|text block)\b/, name => name[0].toUpperCase() + name.slice(1));
}

type Props = {
  scene: Scene;
  edits: Edits;
  selected: Layer;
  linking: boolean;
  onChoose: (index: number) => void;
};

function LayerThumbnail({ layer, scene }: Readonly<{ layer: Layer; scene: Scene }>) {
  const element = scene.elements[layer.index];
  const data = element.localName === 'image' && element.getAttribute('href');
  const Icon = layer.text !== undefined ? FiType : element.localName === 'g' ? FiLayers : FiImage;

  return <span aria-hidden="true" className="layer-thumb">
    {data ? <img alt="" src={data} decoding="async" loading="lazy" /> : <Icon />}
  </span>;
}

export default function LayerPicker({ scene, edits, selected, linking, onChoose }: Readonly<Props>) {
  const id = useId();
  const stack = useRef<HTMLDivElement>(null);
  const layers = scene.layers.filter(item => !linking || canLink(scene, edits, selected.index, item.index)).reverse();
  const label = linking ? 'Link with' : 'Layer';
  // Avoid mounting a long list of decoded thumbnails for complex SVG illustrations.
  const showStack = scene.layers.length <= 32;

  useEffect(() => {
    const panel = stack.current;
    const row = panel?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!panel || !row) return;

    const top = row.offsetTop;
    if (top < panel.scrollTop || top + row.offsetHeight > panel.scrollTop + panel.clientHeight) {
      panel.scrollTop = top - (panel.clientHeight - row.offsetHeight) / 2;
    }
  }, [selected.index, linking]);

  function name(item: Layer) {
    const shared = scene.elements[item.index].closest('defs');
    return layerLabel(item, edits) + (shared ? ' (shared source)' : '');
  }

  return <>
    <div className={showStack ? 'layer-compact-choice' : undefined}>
      <Form.Select aria-label={label} value={linking ? '' : selected.index}
        onChange={event => onChoose(Number(event.currentTarget.value))}>
        {linking && <option value="" disabled>Choose a second layer</option>}
        {layers.map(item => <option key={item.index} value={item.index}>{name(item)}</option>)}
      </Form.Select>
    </div>
    {showStack && <div className="layer-stack" role="group" aria-label={label} ref={stack}>
      {layers.map(item => {
        const active = item.index === selected.index;
        const linked = edits[item.index]?.link !== undefined;
        const title = name(item);

        return <button type="button" key={item.index} aria-pressed={linking ? undefined : active}
          aria-describedby={linked ? id : undefined} title={title} onClick={() => onChoose(item.index)}>
          <LayerThumbnail scene={scene} layer={item} />
          <span className="layer-name">{title}</span>
          {linked && <FiLink2 aria-hidden="true" />}
          {active && <FiCheck className="layer-check" aria-hidden="true" />}
        </button>;
      })}
      <span id={id} className="visually-hidden">Linked</span>
    </div>}
  </>;
}
