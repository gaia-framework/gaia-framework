import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Button, Dropdown, Modal } from 'react-bootstrap';
import { FiCheck, FiCornerUpLeft, FiCornerUpRight, FiDownload, FiLayers } from 'react-icons/fi';
import LayerInspector from './LayerInspector';
import LayerOutline from './LayerOutline';
import { useLayerHistory } from './useLayerHistory';
import LayerSetup from './LayerSetup';
import { layerChoices } from './layerModels';
import type { LayerRequest } from '../../../services/MediaService';
import type { MediaDto, ImageGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useAuth } from '../../../hooks/useAuth';
import { useTheme } from '../../../hooks/useTheme';
import { config } from '../../../config/config';
import { saveOriginalImage } from '../../../utils/downloadOriginalImage';
import { layerDraft } from './layerDraft';
import { readScene, renderScene, type Edits } from './layerDocument';
import { canLink, exportScene, joinLayers, moveLayers } from './layerLinks';
import { pickLayer } from './pickLayer';
import './LayerEditor.css';

type Props = {
  source: MediaDto;
  models: ImageGenerationModelInfo[];
  layerDocumentId?: string;
  onClose: () => void;
};

export default function LayerEditor({ source, models, layerDocumentId, onClose }: Readonly<Props>) {
  const id = useId();
  const { mediaService } = useServices();
  const { currentUser } = useAuth();
  const { theme } = useTheme();
  const draftKey = JSON.stringify([config.apiBaseUrl, config.apiBasePath, currentUser?.id, source.id, ...(layerDocumentId ? [layerDocumentId] : [])]);
  const [original, setOriginal] = useState('');
  const { edits, dirty, canUndo, canRedo, restore, markSaved, commitEdit, endFieldEdit, undo, redo } = useLayerHistory();
  const [confirmClose, setConfirmClose] = useState(false);
  const [index, setIndex] = useState(-1);
  const [busy, setBusy] = useState('Opening');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const [savedHere, setSavedHere] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const [dragPreview, setDragPreview] = useState<Edits>();
  const [showSource, setShowSource] = useState(false);
  const [linking, setLinking] = useState(false);
  const workspace = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState('');
  const drag = useRef<{ pointer: number; controller: AbortController; finish: (x: number, y: number, up: boolean) => void } | null>(null);
  const scene = useMemo(() => original ? readScene(original) : undefined, [original]);
  const layer = scene?.layers.find(item => item.index === index)
    ?? scene?.layers.find(item => item.text !== undefined)
    ?? scene?.layers.find(item => !scene.elements[item.index].closest('defs'))
    ?? scene?.layers[0];
  const svg = useMemo(() => scene ? renderScene(scene, dragPreview ?? edits) : '', [scene, edits, dragPreview]);

  useEffect(() => {
    let active = true;
    setOriginal('');
    setSavedHere(false);
    setError('');
    setAnnouncement('');
    restore({});
    setShowSource(false);
    setLinking(false);
    setConfirmClose(false);
    setIndex(-1);
    setBusy('Opening');
    const controller = new AbortController();
    void layerDraft(draftKey).catch(() => {
      if (active) setError('Local draft storage is unavailable. You can still download your edits.');
    }).then(async draft => {
      if (active && !draft && layerDocumentId) {
        const response = await mediaService.createLayerDocument(source.id, controller.signal, { layerDocumentId });
        if (!active) return;
        const clean = renderScene(readScene(response.svg), {});
        setOriginal(clean);
        restore({});
        return;
      }
      if (active && draft) {
        readScene(draft.svg);
        setOriginal(draft.svg);
        restore(draft.edits);
        setSavedHere(true);
      }
    }).catch(() => {
      if (!active) return;
      setError(layerDocumentId
        ? 'Could not open the prepared layers. Retry without generating again.'
        : 'Could not open the saved draft. Preparing layers again may incur a charge.');
    }).finally(() => { if (active) setBusy(''); });
    return () => { active = false; controller.abort(); abort.current?.abort(); drag.current?.controller.abort(); };
  }, [draftKey, layerDocumentId, mediaService, restore, source.id]);

  useEffect(() => {
    if (!svg) return;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [svg]);

  async function prepare(options: LayerRequest) {
    if (abort.current || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(options.layerDocumentId ? 'Opening' : 'Preparing layers');
    setError('');
    try {
      const { svg: raw } = await mediaService.createLayerDocument(source.id, controller.signal, options);
      const clean = renderScene(readScene(raw), {});
      controller.signal.throwIfAborted();
      const empty = {};
      setOriginal(clean);
      restore(empty);
      try {
        await layerDraft(draftKey, { svg: clean, edits: empty });
        setSavedHere(true);
      } catch {
        setError('Could not save layers on this device. Export the document before closing.');
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not prepare layers.');
    } finally {
      abort.current = null;
      if (!controller.signal.aborted) {
        setConfirmClose(false);
        setBusy('');
      }
    }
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
      await layerDraft(draftKey, { svg: original, edits });
      markSaved(edits);
      setSavedHere(true);
    } catch {
      setError('Could not save on this device. Download the SVG to keep your edits.');
    } finally { setBusy(''); }
  }

  function cancelDrag() {
    drag.current?.controller.abort();
    drag.current = null;
    setDragPreview(undefined);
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
      // Hit testing may still be pending when the pointer is released. Ignore later hover events.
      if (released) return;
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
    const blob = new Blob([format === 'svg' ? exportScene(scene, edits) : svg], { type: 'image/svg+xml' });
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

  function setLinkMode(value: boolean) {
    cancelDrag();
    setLinking(value);
    setAnnouncement('');
  }

  function revert(forward = false) {
    setLinkMode(false);
    if (forward) redo();
    else undo();
  }

  function focusChoice() {
    const panel = workspace.current;
    const stack = panel?.querySelector<HTMLElement>('.layer-stack');
    const active = stack?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ?? stack?.querySelector('button');
    if (active?.offsetWidth) active.focus();
    else panel?.querySelector('select')?.focus();
  }

  function close() {
    if (busy === 'Saving') return;
    if (confirmClose) {
      setConfirmClose(false);
      return;
    }
    cancelDrag();
    if (dirty || preparing) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }

  function handleShortcut(event: React.KeyboardEvent) {
    if (confirmClose || !scene || busy || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      if (!showSource && !linking && !upToDate) void save();
      return;
    }
    if (showSource || (event.target instanceof HTMLElement && event.target.closest('input,textarea,select'))) return;
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      revert(key === 'y' || event.shiftKey);
    }
  }

  const preparing = busy === 'Preparing layers';
  const upToDate = !dirty && (savedHere || Boolean(layerDocumentId));
  const status = busy === 'Saving' ? 'Saving…' : dirty ? 'Unsaved changes' : savedHere ? 'Saved on this device' : 'Original unchanged';

  return <Modal show centered scrollable size="xl" fullscreen="md-down"
    dialogClassName={scene ? 'layer-dialog layer-editing' : 'layer-dialog'}
    data-bs-theme={theme} aria-labelledby={id} onHide={close} onKeyDown={handleShortcut}
    onEscapeKeyDown={event => {
      if (linking && !confirmClose) {
        event.preventDefault();
        setLinkMode(false);
        workspace.current?.querySelector<HTMLButtonElement>('.layer-link-toggle')?.focus();
      }
    }}>
    <Modal.Header closeButton>
      <Modal.Title id={id}><FiLayers aria-hidden="true" /> Edit layers</Modal.Title>
    </Modal.Header>
    <Modal.Body>
      {error && <Alert variant="warning" role="alert" dismissible onClose={() => setError('')}>{error}</Alert>}
      {!scene && <div className="layer-start" inert={confirmClose}>
        <img src={source.signedUrl} alt="Source for layer editing" />
        {layerDocumentId
          ? <Button disabled={Boolean(busy)} onClick={() => void prepare({ layerDocumentId })}>
            {busy ? 'Opening…' : 'Open prepared layers'}
          </Button>
          : <LayerSetup models={layerChoices(source, models)} busy={busy} disabled={!currentUser?.id}
            onPrepare={options => void prepare(options)} />}
      </div>}
      {scene && layer && <div className="layer-workspace" ref={workspace} inert={confirmClose}>
        <div className="layer-canvas">
          <div className="layer-toolbar">
            <div className="layer-views" role="group" aria-label="Compare image">
              {['Layers', 'Original'].map(view => (
                <button key={view} type="button" aria-pressed={showSource === (view === 'Original')}
                  onClick={() => { setShowSource(view === 'Original'); setLinkMode(false); }}>
                  {view}
                </button>
              ))}
            </div>
            <div className="layer-history" role="group" aria-label="Edit history">
              <button type="button" aria-label="Undo" title="Undo" disabled={showSource || !canUndo}
                onClick={() => revert()}><FiCornerUpLeft aria-hidden="true" /></button>
              <button type="button" aria-label="Redo" title="Redo" disabled={showSource || !canRedo}
                onClick={() => revert(true)}><FiCornerUpRight aria-hidden="true" /></button>
            </div>
          </div>
          <div className="layer-stage">
            {showSource ? <img src={source.signedUrl} alt="Original before layer edits" className="layer-original" /> : preview && <button
              type="button" className="layer-surface" aria-label="Select or move a layer"
              style={{ aspectRatio: scene.width / scene.height, width: 'min(100cqw, ' + (100 * scene.width / scene.height) + 'cqh)' }}
              onClick={event => { if (event.detail === 0) focusChoice(); }}
              aria-describedby={id + '-move'} onPointerDown={startGesture}
              onPointerMove={event => {
                if (drag.current?.pointer === event.pointerId) drag.current.finish(event.clientX, event.clientY, false);
              }}
              onPointerUp={event => {
                if (drag.current?.pointer === event.pointerId) drag.current.finish(event.clientX, event.clientY, true);
              }}
              onPointerCancel={cancelDrag} onKeyDown={event => {
                const delta: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
                const direction = delta[event.key];
                if (!direction) return;
                event.preventDefault();
                const step = event.shiftKey ? 10 : 1;
                if (!linking) commitEdit(moveLayers(scene, edits, layer.index, direction[0] * step, direction[1] * step));
              }}>
              <img src={preview} alt="Edited layer preview" draggable={false} />
              {!dragPreview && <LayerOutline scene={scene} edits={edits} index={layer.index} />}
            </button>}
          </div>
          <small id={id + '-move'} className="layer-hint">{showSource
            ? 'Viewing the original. Choose Layers to continue editing.'
            : linking ? 'Select a second object on the image or in the layer list.'
              : <>Drag a layer to move it.<span className="layer-key-hint"> Use arrow keys to nudge, or Shift + arrow for a larger step.</span></>}
          </small>
        </div>
        <LayerInspector scene={scene} layer={layer} edits={edits} linking={linking} disabled={showSource}
          onBlur={endFieldEdit} onLinking={setLinkMode} onChoose={choose} announcement={announcement}
          onEdit={(next, key) => {
            setAnnouncement('');
            commitEdit(next, key);
          }} />
      </div>}
    </Modal.Body>
    {confirmClose && <Modal.Footer className="layer-footer layer-confirm">
      <span role="alert">{preparing ? 'Stop waiting? The provider may still charge for this request.' : 'Discard unsaved changes?'}</span>
      <Button autoFocus variant="outline-secondary" onClick={() => setConfirmClose(false)}>
        {preparing ? 'Keep waiting' : 'Keep editing'}
      </Button>
      <Button variant="danger" onClick={onClose}>{preparing ? 'Stop waiting' : 'Discard edits'}</Button>
    </Modal.Footer>}
    {scene && !confirmClose && <Modal.Footer className="layer-footer">
      <small role="status">{!dirty && savedHere && <FiCheck aria-hidden="true" />} {status}</small>
      <Dropdown drop="up" align="end">
        <Dropdown.Toggle variant="outline-secondary" aria-label="Export" disabled={showSource || linking || Boolean(busy)}>
          <FiDownload aria-hidden="true" /> Export
        </Dropdown.Toggle>
        <Dropdown.Menu>
          <Dropdown.Item as="button" onClick={() => void download('svg')}>Download SVG</Dropdown.Item>
          <Dropdown.Item as="button" onClick={() => void download('png')}>Download PNG</Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown>
      {upToDate
        ? <Button disabled={Boolean(busy)} onClick={onClose}>Done</Button>
        : <Button disabled={Boolean(busy) || showSource || linking} onClick={() => void save()}>Save edits</Button>}
    </Modal.Footer>}
  </Modal>;
}
