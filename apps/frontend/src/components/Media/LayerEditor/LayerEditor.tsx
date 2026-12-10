import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Button, Dropdown, Form, Modal, Spinner } from 'react-bootstrap';
import { FiDownload, FiLink2, FiRotateCcw } from 'react-icons/fi';
import type { MediaDto } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useAuth } from '../../../hooks/useAuth';
import { useTheme } from '../../../hooks/useTheme';
import { config } from '../../../config/config';
import { saveOriginalImage } from '../../../utils/downloadOriginalImage';
import { layerDraft } from './layerDraft';
import { readScene, renderScene, type Edits, type LayerEdit } from './layerDocument';
import { canLink, exportScene, joinLayers, moveLayers, peers, unlinkLayer } from './layerLinks';
import { pickLayer } from './pickLayer';
import './LayerEditor.css';

type Props = { source: MediaDto; onClose: () => void };

export default function LayerEditor({source,onClose}: Readonly<Props>) {
  const id = useId();
  const {mediaService} = useServices();
  const {currentUser} = useAuth();
  const {theme} = useTheme();
  const draftKey = JSON.stringify([config.apiBaseUrl,config.apiBasePath,currentUser?.id,source.id]);
  const [original,setOriginal] = useState('');
  const [edits,setEdits] = useState<Edits>({});
  const [saved,setSaved] = useState<Edits>({});
  const [history,setHistory] = useState<Edits[]>([]);
  const [index,setIndex] = useState(-1);
  const [busy,setBusy] = useState('Opening');
  const [error,setError] = useState('');
  const [preview,setPreview] = useState('');
  const [savedHere,setSavedHere] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const [dragPreview,setDragPreview] = useState<Edits>();
  const [showSource, setShowSource] = useState(false);
  const [linking,setLinking] = useState(false);
  const layerSelect = useRef<HTMLSelectElement>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const [announcement,setAnnouncement] = useState('');
  const drag = useRef<{ pointer: number; controller: AbortController; finish: (x: number, y: number, up: boolean) => void } | null>(null);
  const scene = useMemo(() => original ? readScene(original) : undefined,[original]);
  const layer = scene?.layers.find(l => l.index === index) ?? scene?.layers.find(l => l.text !== undefined) ?? scene?.layers.find(l => !scene.elements[l.index].closest('defs')) ?? scene?.layers[0];
  const current = layer ? edits[layer.index] ?? {} : {};
  const svg = useMemo(() => scene ? renderScene(scene, dragPreview ?? edits) : '', [scene, edits, dragPreview]);
  const linked = layer ? peers(edits, layer.index).filter(i => i !== layer.index) : [];
  const canStartLink = scene && layer && !scene.elements[layer.index].closest('defs');
  const dirty = edits !== saved;

  useEffect(() => {
    let active = true;
    setOriginal('');
    setSavedHere(false);
    setError('');
    setHistory([]);
    setIndex(-1);
    setBusy('Opening');
    void layerDraft(draftKey).then(draft => {
      if (active && draft) {
        readScene(draft.svg);
        setOriginal(draft.svg);
        setEdits(draft.edits);
        setSaved(draft.edits);
        setSavedHere(true);
      }
    }).catch(() => {
      if (active) setError('Local draft storage is unavailable. You can still download your edits.');
    }).finally(() => { if (active) setBusy(''); });
    return () => { active = false; abort.current?.abort(); drag.current?.controller.abort(); };
  },[draftKey]);

  useEffect(() => {
    if (!svg) return;
    const url = URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  },[svg]);

  async function prepare() {
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy('Preparing layers');
    setError('');
    try {
      const {svg:raw} = await mediaService.createLayerDocument(source.id,controller.signal);
      const clean = renderScene(readScene(raw),{});
      controller.signal.throwIfAborted();
      const empty = {};
      setOriginal(clean);
      setEdits(empty);
      setSaved(empty);
      await layerDraft(draftKey,{svg:clean,edits:empty});
      setSavedHere(true);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not prepare layers.');
    } finally {
      abort.current = null;
      if (!controller.signal.aborted) setBusy('');
    }
  }

  function change(patch: LayerEdit) {
    if (!layer) return;
    commitEdit({...edits,[layer.index]:{...current,...patch}});
  }

  function commitEdit(next: Edits) {
    if (next === edits) return;
    setHistory(previous => [...previous.slice(-39), edits]);
    setEdits(next);
  }

  function choose(target: number) {
    if (!scene || !layer) return;
    if (!linking) {
      setIndex(target);
      setAnnouncement('');
      return;
    }
    if (!canLink(scene, edits, layer.index, target)) {
      setAnnouncement('Choose a separate layer outside the selected group.');
      return;
    }
    commitEdit(joinLayers(scene, edits, layer.index, target));
    setLinking(false);
    setAnnouncement('Layers linked.');
  }

  async function save() {
    setError('');
    setBusy('Saving');
    try {
      await layerDraft(draftKey,{svg:original,edits});
      setSaved(edits);
      setSavedHere(true);
    } catch {
      setError('Could not save on this device. Download the SVG to keep your edits.');
    } finally { setBusy(''); }
  }

  function startGesture(event: React.PointerEvent<HTMLButtonElement>) {
    if (!scene || !layer || !event.isPrimary || event.button !== 0) return;
    drag.current?.controller.abort();
    setDragPreview(undefined);
    const controller = new AbortController();
    const image = event.currentTarget.querySelector('img');
    if (!image) return;
    const rect = image.getBoundingClientRect();
    const startX = event.clientX, startY = event.clientY;
    let target: number | undefined;
    let ready = false, released = false;
    let dx = 0, dy = 0;
    function finish(x: number, y: number, up: boolean) {
      dx = x - startX;
      dy = y - startY;
      released = up;
      update();
    }
    const update = () => {
      if (!ready || controller.signal.aborted) return;
      if (released) {
        drag.current = null;
        setDragPreview(undefined);
      }
      if (target === undefined) return;
      if (linking) {
        if (released) choose(target);
        return;
      }
      if (Math.hypot(dx,dy) < 3) {
        setDragPreview(undefined);
        return;
      }
      const next = moveLayers(scene, edits, target, dx * scene.width / rect.width, dy * scene.height / rect.height);
      if (released) commitEdit(next);
      else setDragPreview(next);
    };
    drag.current = { pointer: event.pointerId, controller, finish };
    event.currentTarget.setPointerCapture(event.pointerId);
    void pickLayer(scene, edits, (startX-rect.left)/rect.width, (startY-rect.top)/rect.height, controller.signal, linking)
      .then(hit => {
        if (controller.signal.aborted) return;
        target = hit;
        ready = true;
        if (hit !== undefined && !linking) choose(hit);
        update();
      }).catch(() => {
        if (!controller.signal.aborted) setAnnouncement('Use the layer list to select this element.');
      });
  }

  async function download(format: 'png' | 'svg') {
    if (!scene || !svg) return;
    const name = (source.fileName || 'image').replace(/\.[^.]+$/,'') + '-edited.' + format;
    const blob = new Blob([format === 'svg' ? exportScene(scene, edits) : svg],{type:'image/svg+xml'});
    if (format === 'svg') { saveOriginalImage(blob,name); return; }
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = scene.width;
      canvas.height = scene.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error();
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,'image/png'));
      if (!png) throw new Error();
      saveOriginalImage(png,name);
    } catch { setError('PNG export failed. You can still download the SVG.'); }
    finally { URL.revokeObjectURL(url); }
  }

  function close() {
    if (!scene || !dirty || window.confirm('Close without saving these layer edits?')) onClose();
  }

  return <Modal show centered scrollable size="xl" fullscreen="md-down" dialogClassName="layer-dialog" data-bs-theme={theme} aria-labelledby={id} onHide={close}
    onEscapeKeyDown={event => {
      if (linking) {
        event.preventDefault();
        setLinking(false);
        setAnnouncement('Linking cancelled.');
        linkButton.current?.focus();
      }
    }}>
    <Modal.Header closeButton><Modal.Title id={id}>Edit layers</Modal.Title></Modal.Header>
    <Modal.Body>
      {error && <Alert variant="warning" role="alert">{error}</Alert>}
      {!scene && <div className="layer-start">
        <img src={source.signedUrl} alt="Source image" />
        <div><p>{source.generationModel?.startsWith('ideogram/')
          ? 'Ideogram makes detected text editable. Fonts and placement can differ from the original, and traces of the original lettering can remain in the background.'
          : <>Prepare editable layers with Nano Banana 3 on {source.generationModel?.startsWith('vertex/') ? 'Vertex AI' : 'Gemini'}. Fine textures and lighting can change.</>}</p>
          <Button disabled={Boolean(busy) || !currentUser?.id} onClick={() => void prepare()}>{busy ? <><Spinner size="sm" /> {busy}…</> : 'Prepare layers'}</Button>
        </div>
      </div>}
      {scene && layer && <div className="layer-workspace">
        <div className="layer-canvas">
          <div className="layer-toolbar">
            <div className="layer-views" role="group" aria-label="Compare image">
              {['Layers', 'Original'].map(view => (
                <button key={view} type="button" aria-pressed={showSource === (view === 'Original')}
                  onClick={() => { setShowSource(view === 'Original'); setLinking(false); }}>
                  {view}
                </button>
              ))}
            </div>
            <Button size="sm" variant="outline-secondary" aria-label="Undo" disabled={showSource || !history.length} onClick={() => {
              setLinking(false);
              setAnnouncement('');
              setEdits(history[history.length - 1]);
              setHistory(history.slice(0, -1));
            }}><FiRotateCcw aria-hidden="true" /> Undo</Button>
          </div>
          <div className="layer-stage">
          {showSource ? <img src={source.signedUrl} alt="Original image" className="layer-original" /> : preview && <button
            type="button" className="layer-surface" aria-label="Select or move a layer"
            onClick={event => { if (event.detail === 0) layerSelect.current?.focus(); }}
            aria-describedby={id+'-move'} onPointerDown={startGesture}
            onPointerMove={event => {
              if (drag.current?.pointer === event.pointerId) drag.current.finish(event.clientX,event.clientY,false);
            }}
            onPointerUp={event => {
              if (drag.current?.pointer === event.pointerId) drag.current.finish(event.clientX,event.clientY,true);
            }}
            onPointerCancel={() => {
              drag.current?.controller.abort();
              drag.current = null;
              setDragPreview(undefined);
            }} onKeyDown={event => {
              const delta: Record<string,[number,number]> = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
              const direction = delta[event.key];
              if (!direction) return;
              event.preventDefault();
              const step = event.shiftKey ? 10 : 1;
              if (!linking) commitEdit(moveLayers(scene, edits, layer.index, direction[0]*step, direction[1]*step));
            }}>
              <img src={preview} alt="Edited layer preview" draggable={false} />
            </button>}
          </div>
          <small id={id+'-move'} className="layer-hint">{showSource
            ? 'Viewing the original. Choose Layers to continue editing.'
            : <>Select and drag an object to move it.<span className="layer-key-hint"> Use arrow keys to nudge, or Shift + arrow for a larger step.</span></>}</small>
        </div>
        <fieldset className="layer-controls" disabled={showSource} aria-label="Layer properties">
          <Form.Group controlId={id+'-layer'}><Form.Label>{linking ? 'Link with' : 'Layer'}</Form.Label>
            <Form.Select ref={layerSelect} value={linking ? '' : layer.index} onChange={e => choose(Number(e.target.value))}>
              {linking && <option value="" disabled>Choose a second layer</option>}
              {scene.layers.filter(l => !linking || canLink(scene,edits,layer.index,l.index)).map(l => (
                <option key={l.index} value={l.index}>
                  {edits[l.index]?.text || l.label}{scene.elements[l.index].closest('defs') ? ' (shared source)' : ''}
                </option>
              ))}
            </Form.Select>
          </Form.Group>
          <div className="layer-link-actions">
            {linked.length > 0 && <p className="layer-members"><FiLink2 aria-hidden="true" /> Linked to {linked.map(i => edits[i]?.text || scene.layers.find(l => l.index === i)?.label).join(', ')}</p>}
            {linking && <p>Click the object to link with {edits[layer.index]?.text || layer.label}, or choose it from the list.</p>}
            {canStartLink && <Button ref={linkButton} size="sm" variant="outline-secondary" onClick={() => {
              setLinking(!linking); setAnnouncement('');
            }}>{linking ? 'Cancel linking' : 'Link layers'}</Button>}
            {linked.length > 0 && !linking && <Button size="sm" variant="link" onClick={() => {
              commitEdit(unlinkLayer(edits,layer.index)); setAnnouncement('Layer unlinked.');
            }}>Unlink layer</Button>}
            <small className="layer-feedback" role="status">{announcement}</small>
          </div>
          {layer.text !== undefined && <Form.Group controlId={id+'-text'}><Form.Label>Text</Form.Label>
            <Form.Control maxLength={4000} value={current.text ?? layer.text} onChange={e => change({text:e.target.value})} />
          </Form.Group>}
          {layer.paintAttribute && <Form.Group controlId={id+'-color'}><Form.Label>{layer.paintAttribute === 'stroke' ? 'Stroke color' : 'Fill color'}</Form.Label>
            <LayerColor value={current.color ?? toHex(layer.paint)} onChange={color => change({color})} />
          </Form.Group>}
          <div className="layer-position">
            {(['x', 'y'] as const).map(axis => (
              <OffsetField key={layer.index + axis} id={id + axis} axis={axis} value={current[axis] ?? 0}
                onChange={value => {
                  const delta = value - (current[axis] ?? 0);
                  if (delta) commitEdit(moveLayers(scene, edits, layer.index, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0, true));
                }} />
            ))}
          </div>
        </fieldset>
      </div>}
    </Modal.Body>
    {scene && <Modal.Footer className="layer-footer"><small role="status" className="me-auto">{dirty ? 'Unsaved changes' : savedHere ? 'Saved on this device' : ''}</small>
      <Dropdown drop="up" align="end">
        <Dropdown.Toggle variant="outline-secondary" aria-label="Export"><FiDownload aria-hidden="true" /> Export</Dropdown.Toggle>
        <Dropdown.Menu>
          <Dropdown.Item as="button" onClick={() => void download('svg')}>Download SVG</Dropdown.Item>
          <Dropdown.Item as="button" onClick={() => void download('png')}>Download PNG</Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown>
      <Button disabled={Boolean(busy) || !dirty && savedHere} onClick={() => void save()}>Save edits</Button>
    </Modal.Footer>}
  </Modal>;
}

function OffsetField({ id, axis, value, onChange }: {
  id: string; axis: 'x' | 'y'; value: number; onChange: (value: number) => void;
}) {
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

function LayerColor({value,onChange}: { value: string; onChange: (value: string) => void }) {
  const [hex,setHex] = useState(value);
  useEffect(() => setHex(value),[value]);
  return <div className="layer-color">
    <Form.Control type="color" value={value} onInput={e => onChange((e.currentTarget as HTMLInputElement).value)} />
    <input aria-label="Hex color" className="form-control" value={hex} maxLength={7} spellCheck={false}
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
