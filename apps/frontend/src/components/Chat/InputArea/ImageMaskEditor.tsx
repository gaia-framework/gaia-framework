import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Modal } from '@mui/material';
import BrushOutlined from '@mui/icons-material/BrushOutlined';
import RemoveCircleOutline from '@mui/icons-material/RemoveCircleOutlineOutlined';
import PanToolOutlined from '@mui/icons-material/PanToolOutlined';
import Undo from '@mui/icons-material/Undo';
import Close from '@mui/icons-material/Close';
import Add from '@mui/icons-material/Add';
import Remove from '@mui/icons-material/Remove';
import VisibilityOutlined from '@mui/icons-material/VisibilityOutlined';
import VisibilityOffOutlined from '@mui/icons-material/VisibilityOffOutlined';
import { clamp, exportMask, fittedImage, fitView, paintSegment, restoreMask, wheelZoomFactor, zoomView } from './imageMaskDrawing';
import type { ImageView, Point, Size, Stroke } from './imageMaskDrawing';
import './ImageMaskEditor.css';

interface Props {
  sourceUrl: string;
  selectionHint?: string;
  initialMask?: Blob;
  maxInputPixels?: number;
  onApply: (mask: Blob) => void;
  onCancel: () => void;
}

const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const span = (a: Point, b: Point) => Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));

export default function ImageMaskEditor({ sourceUrl, initialMask, maxInputPixels, selectionHint, onApply, onCancel }: Readonly<Props>) {
  const title = useId();
  const help = useId();
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const layer = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement | null>(null);
  const history = useRef<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const [panGesture, setPanGesture] = useState<'pan' | 'secondary' | null>(null);
  const [size, setSize] = useState<Size>();
  const [frame, setFrame] = useState<Size>({ width: 1, height: 1 });
  const [view, setView] = useState<ImageView>(fitView);
  const [tool, setTool] = useState<'brush' | 'erase' | 'pan'>('brush');
  const [diameter, setDiameter] = useState(32);
  const [showOverlay, setShowOverlay] = useState(true);
  const [cursor, setCursor] = useState<Point>();
  const [count, setCount] = useState(0);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useLayoutEffect(() => {
    const el = stage;
    if (!el) return;
    const resize = () => setFrame({ width: el.clientWidth || 1, height: el.clientHeight || 1 });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stage]);

  const replay = useCallback(() => {
    const canvas = layer.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (base.current) ctx.drawImage(base.current, 0, 0);
    for (const stroke of history.current) stroke.points.forEach((_, i) => paintSegment(ctx, stroke, i));
  }, []);

  useEffect(() => {
    let active = true;
    if (!size) return;
    setReady(false);
    async function initialize(dimensions: Size) {
      try {
        const restored = initialMask ? await restoreMask(initialMask, dimensions) : null;
        if (!active) return;
        base.current = restored;
        history.current = [];
        setCount(0);
        replay();
        setReady(true);
      } catch { if (active) setError('Could not open the saved selection. Close the editor and try again.'); }
    }
    void initialize(size);
    return () => { active = false; };
  }, [initialMask, size, replay]);

  useEffect(() => {
    if (!stage || !size || !ready || saving) return;
    const onWheel = (event: WheelEvent) => {
      const { deltaMode, deltaY } = event;
      if (!event.cancelable || deltaY === 0) return;
      event.preventDefault();
      if (pointers.current.size) return;
      const rect = stage.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = wheelZoomFactor(deltaY, deltaMode, frame.height);
      setView(previous => zoomView(size, frame, previous, previous.zoom * factor, anchor, anchor));
      setCursor(anchor);
    };
    // Ctrl+wheel (including trackpad pinch) needs a non-passive listener to keep zoom inside the canvas.
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [stage, size, ready, saving, frame]);

  const fit = size && fittedImage(size, frame, view);
  const hasSelection = Boolean(initialMask || count);
  const showCursor = ready && !panGesture && tool !== 'pan' && cursor && fit
    && cursor.x >= fit.left && cursor.x < fit.left + fit.width
    && cursor.y >= fit.top && cursor.y < fit.top + fit.height;
  const center = { x: frame.width / 2, y: frame.height / 2 };
  function zoom(factor: number) {
    if (size) setView(previous => zoomView(size, frame, previous, previous.zoom * factor, center, center));
    setCursor(undefined);
  }
  function undo() {
    if (pointers.current.size || !history.current.length) return;
    history.current.pop();
    setCount(history.current.length);
    setError('');
    replay();
  }
  function localPoint(event: PointerEvent<HTMLDivElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function imagePoint(point: Point) {
    return fit && { x: (point.x - fit.left) / fit.scale, y: (point.y - fit.top) / fit.scale };
  }
  function startStroke(point: Point) {
    const pos = imagePoint(point);
    const ctx = layer.current?.getContext('2d');
    if (!size || !fit || !ctx || !pos || pos.x < 0 || pos.y < 0 || pos.x >= size.width || pos.y >= size.height) return;
    setShowOverlay(true);
    setError('');
    const stroke = { erase: tool === 'erase', width: diameter / fit.scale, points: [pos] };
    drawing.current = stroke;
    paintSegment(ctx, stroke, 0);
  }
  function finishStroke() {
    if (drawing.current) {
      history.current.push(drawing.current);
      setCount(history.current.length);
    }
    drawing.current = null;
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    const secondaryDrag = event.pointerType === 'mouse' && event.button === 2;
    if (!ready || saving || (event.button !== 0 && !secondaryDrag)) return;
    const point = localPoint(event);
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point);
    setCursor(point);
    if (pointers.current.size === 2) {
      // Remove the first finger's tentative stroke when a pinch starts.
      drawing.current = null;
      replay();
      setPanGesture('pan');
      setCursor(undefined);
    } else if (pointers.current.size === 1) {
      if (secondaryDrag) setPanGesture('secondary');
      else if (tool === 'pan') setPanGesture('pan');
      else startStroke(point);
    }
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const point = localPoint(event);
    if (!size || !ready) return;
    const active = pointers.current;
    const previous = active.get(event.pointerId);
    if (!previous) {
      if (event.pointerType !== 'touch' && !active.size) {
        setCursor(point);
      }
      return;
    }
    const before = [...active.values()];
    active.set(event.pointerId, point);
    if (active.size === 2) {
      const [a, b] = [...active.values()];
      const [oldA, oldB] = before;
      setView(v => zoomView(size, frame, v, v.zoom * span(a, b) / span(oldA, oldB), midpoint(oldA, oldB), midpoint(a, b)));
    } else if (active.size === 1 && panGesture) {
      if (panGesture === 'secondary' && !(event.buttons & 2)) {
        setPanGesture(null);
        setCursor(point);
        return;
      }
      setView(v => zoomView(size, frame, v, v.zoom, previous, point));
    } else if (active.size === 1 && drawing.current) {
      // A chorded mouse reports pointerup only after the last button is released.
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) { finishStroke(); return; }
      const pos = imagePoint(point);
      const ctx = layer.current?.getContext('2d');
      if (ctx && pos) {
        drawing.current.points.push(pos);
        paintSegment(ctx, drawing.current, drawing.current.points.length - 1);
      }
      setCursor(point);
    }
  }
  function pointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (event.type === 'pointercancel') { drawing.current = null; replay(); }
    else finishStroke();
    if (!pointers.current.size) setPanGesture(null);
    if (event.pointerType === 'touch') setCursor(undefined);
    else if (event.type === 'pointerup') setCursor(localPoint(event));
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!ready || saving || pointers.current.size) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
    const position = cursor ?? center;
    const step = event.shiftKey ? 20 : 2;
    const moves: Record<string, Point> = { ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step } };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      if (tool === 'pan' && size) setView(v => zoomView(size, frame, v, v.zoom, position, { x: position.x + move.x, y: position.y + move.y }));
      else setCursor({ x: clamp(position.x + move.x, 0, frame.width), y: clamp(position.y + move.y, 0, frame.height) });
    } else if (event.key === ' ' && tool !== 'pan') {
      event.preventDefault();
      startStroke(position);
      finishStroke();
      setCursor(position);
    }
  }
  async function apply() {
    if (!layer.current || !ready || saving) return;
    setSaving(true);
    try {
      const blob = await exportMask(layer.current);
      if (alive.current) onApply(blob);
    } catch (e) {
      if (alive.current) { setError(e instanceof Error ? e.message : 'Could not save the selection.'); setSaving(false); }
    }
  }

  return <Modal open onClose={onCancel} className="image-mask-modal">
    <div role="dialog" aria-modal="true" aria-labelledby={title} aria-describedby={`${title}-description`} className="image-mask-dialog" tabIndex={-1}>
      <header><div><h2 id={title}>{initialMask ? 'Edit selection' : 'Select area'}</h2>
        <p id={`${title}-description`}>{selectionHint ? `Brush over the area to edit. ${selectionHint}` : 'Brush over each area to change, including any reflections.'}</p></div>
        <button type="button" className="mask-icon" aria-label="Close" onClick={onCancel}><Close /></button></header>
      <div className="mask-controls" role="group" aria-label="Selection controls">
        <div className="mask-tools" role="group" aria-label="Canvas tools">{(['brush', 'erase', 'pan'] as const).map(mode => {
          const Icon = mode === 'brush' ? BrushOutlined : mode === 'erase' ? RemoveCircleOutline : PanToolOutlined;
          const label = { brush: 'Brush', erase: 'Erase', pan: 'Pan' }[mode];
          return <button type="button" key={mode} aria-pressed={tool === mode} onClick={() => setTool(mode)}
            title={mode === 'pan' ? 'Pan (or right-drag on the image)' : undefined}><Icon />{label}</button>;
        })}</div>
        <label className="mask-size">Size <input type="range" aria-label="Brush size" min="4" max="120" disabled={tool === 'pan'}
          value={diameter} onChange={event => setDiameter(Number(event.target.value))} />
          <output>{diameter}</output></label>
        <div className="mask-review" role="group" aria-label="Review selection">
          <button type="button" aria-label="Undo stroke" title="Undo stroke (Ctrl or ⌘ + Z)" className="mask-icon" disabled={!count || saving} onClick={undo}><Undo /></button>
          <button type="button" className="mask-icon" aria-label="Show selection overlay" aria-pressed={showOverlay}
            title={showOverlay ? 'Hide selection overlay' : 'Show selection overlay'} disabled={!ready || !hasSelection}
            onClick={() => setShowOverlay(value => !value)}>{showOverlay ? <VisibilityOutlined /> : <VisibilityOffOutlined />}</button>
        </div>
        <div className="mask-zoom" role="group" aria-label="Image zoom"><button type="button" className="mask-icon" aria-label="Zoom out" title="Zoom out (or scroll down over the image)" disabled={view.zoom <= 1} onClick={() => zoom(1 / 1.5)}><Remove /></button>
          <button type="button" className="mask-fit" title="Fit image" aria-label="Fit image" onClick={() => { setView(fitView); setCursor(undefined); }}>{view.zoom === 1 ? 'Fit' : Math.round(view.zoom * 100) + '%'}</button>
          <button type="button" className="mask-icon" aria-label="Zoom in" title="Zoom in (or scroll up over the image)" disabled={view.zoom >= 8} onClick={() => zoom(1.5)}><Add /></button></div>
      </div>
      <div ref={setStage} className={'mask-stage mask-stage--' + tool + (panGesture ? ' mask-stage--panning' : '') + (showCursor ? ' mask-stage--cursor' : '')} role="group" tabIndex={0} aria-label="Paint image selection" aria-describedby={help}
        onContextMenu={event => {
          if (event.button === 2 && (!('pointerType' in event.nativeEvent) || event.nativeEvent.pointerType === 'mouse')) event.preventDefault();
        }}
        onKeyDown={keyDown} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerCancel={pointerEnd} onPointerUp={pointerEnd} onLostPointerCapture={pointerEnd}
        onPointerLeave={() => { if (!pointers.current.size) setCursor(undefined); }}>
        <div className="mask-image" style={fit ? { width: fit.width, height: fit.height, left: fit.left, top: fit.top } : { visibility: 'hidden' }}>
          <img src={sourceUrl} alt="Original before masking" draggable={false}
            onLoad={e => {
              const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
              if (maxInputPixels && width * height > maxInputPixels) {
                setError(`This image exceeds the server limit of ${maxInputPixels.toLocaleString()} pixels. Choose a smaller source image.`);
              } else setSize({ width, height });
            }}
            onError={() => setError('Could not load the original image. Close the editor and try again.')} />
          {size && <canvas ref={layer} width={size.width} height={size.height} aria-hidden="true" style={{ visibility: showOverlay ? 'visible' : 'hidden' }} />}
        </div>
        {showCursor && cursor && <span aria-hidden="true" className="mask-cursor"
          style={{ width: diameter, height: diameter, left: cursor.x, top: cursor.y }} />}
        {!ready && !error && <span className="mask-loading" role="status">Loading image…</span>}
      </div>
      <span className="visually-hidden" id={help}>Use arrow keys to move the brush and Space to paint. Hold Shift to move further.</span>
      {error && <p className="mask-error" role="alert">{error}</p>}
      <footer><button type="button" className="btn btn-outline-secondary" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={!ready || saving || (!initialMask && !count)}
          onClick={() => void apply()}>{saving ? 'Saving…' : 'Use selection'}</button></footer>
    </div>
  </Modal>;
}
