import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import RemoveRoundedIcon from '@mui/icons-material/RemoveRounded';
import MyLocationRoundedIcon from '@mui/icons-material/MyLocationRounded';
import FitScreenRoundedIcon from '@mui/icons-material/FitScreenRounded';
import type { KeyboardEvent, PointerEvent } from 'react';
import type { WorkflowDefinition, WorkflowPosition } from '@gaia-framework/browser-sdk';
import { useWorkflowCanvasPan } from './useWorkflowCanvasPan';
import { useWorkflowCanvasZoom } from './useWorkflowCanvasZoom';
import { arrangeWorkflow, edgePath, workflowBounds, workflowCardSize } from './workflowLayout';
import { WorkflowCanvasScene, type WorkflowCardHandlers } from './WorkflowCanvasScene';
import { WorkflowOverviewCaption } from './WorkflowOverviewCaption';

interface NodeDrag {
  id: string;
  pointer: number;
  clientX: number;
  clientY: number;
  zoom: number;
  origin: WorkflowPosition;
  point?: WorkflowPosition;
}

export default function WorkflowCanvas({
  graph,
  selected,
  select,
  move,
  connectTarget,
  focusRequest,
  expanded = false,
  initialFit = false,
}: Readonly<{
  graph: WorkflowDefinition;
  selected: string;
  select: (id: string) => void;
  move: (id: string, position: WorkflowPosition) => void;
  connectTarget?: (id: string) => void;
  focusRequest?: { id: string };
  expanded?: boolean;
  initialFit?: boolean;
}>) {
  const drag = useRef<NodeDrag | null>(null);
  const dragFrame = useRef<number | null>(null);
  useLayoutEffect(() => () => {
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
  }, []);
  const [preview, setPreview] = useState<{ id: string; point: WorkflowPosition; zoom: number }>();
  const canvas = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setArea({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const places = useMemo(() => {
    const layout = { ...arrangeWorkflow(graph), ...graph.layout };
    return new Map(graph.nodes.map((node) => [node.id, layout[node.id]]));
  }, [graph]);
  const pan = useWorkflowCanvasPan();
  const outlets = useMemo(() => {
    const grouped = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      const list = grouped.get(edge.from) ?? new Set<string>();
      list.add(edge.outcome);
      grouped.set(edge.from, list);
    }
    return new Map(
      [...grouped].map(([id, outcomes]) => [
        id,
        new Map([...outcomes].map((outcome, index) => [outcome, (index - (outcomes.size - 1) / 2) * 18])),
      ]),
    );
  }, [graph.edges]);
  const incoming = useMemo(() => new Set(graph.edges.map((edge) => edge.to)), [graph.edges]);
  const positions = useMemo(() => {
    if (!preview) return places;
    return new Map(places).set(preview.id, preview.point);
  }, [places, preview]);
  // A drag preview keeps the saved graph's frame of reference until the pointer is released.
  const { minX, minY, width, height } = useMemo(() => workflowBounds([...places.values()]), [places]);
  const wires = useMemo(() => {
    const obstacles = Array.from(positions, ([id, point]) => ({ id, ...point }));
    return graph.edges.flatMap(edge => {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) return [];
      const offset = outlets.get(edge.from)?.get(edge.outcome) ?? 0;
      const path = edgePath(from, to, { x: minX, y: minY }, offset, obstacles, edge.from, edge.to);
      return [{ edge, path }];
    });
  }, [graph.edges, positions, outlets, minX, minY]);
  const entry = places.get(graph.entry);
  const start = places.get(selected) ?? entry;
  const viewport = useWorkflowCanvasZoom(canvas, area, { width, height }, {
    x: (start?.x ?? minX) - minX + workflowCardSize.width / 2,
    y: (start?.y ?? minY) - minY + workflowCardSize.height / 2,
  }, expanded, initialFit);
  const zoom = preview?.zoom ?? viewport.zoom;
  const selectedPosition = positions.get(selected);
  const selectedNode = useMemo(() => graph.nodes.find(node => node.id === selected), [graph.nodes, selected]);

  function focusStep(position?: WorkflowPosition, targetZoom?: number) {
    if (!position) return;
    viewport.focus({
      x: position.x - minX + workflowCardSize.width / 2,
      y: position.y - minY + workflowCardSize.height / 2,
    }, targetZoom);
  }

  const handledFocus = useRef<typeof focusRequest>(undefined);
  const jumpToStep = useEffectEvent((id: string) => focusStep(places.get(id), Math.max(1, viewport.zoom)));
  useLayoutEffect(() => {
    if (!focusRequest || handledFocus.current === focusRequest || !places.has(focusRequest.id)) return;
    handledFocus.current = focusRequest;
    jumpToStep(focusRequest.id);

    // Let the next keyboard command act on the found step without moving the page.
    const card = canvas.current?.querySelector<HTMLButtonElement>('button[data-workflow-node][aria-pressed="true"]');
    if (card?.dataset.workflowNode === focusRequest.id) card.focus({ preventScroll: true });
  }, [focusRequest, places]);

  function zoomShortcut(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    switch (event.key) {
      case '+':
      case '=':
        viewport.zoomBy(1.25);
        break;
      case '-':
        viewport.zoomBy(1 / 1.25);
        break;
      case '0':
        focusStep(selectedPosition ?? entry, 1);
        break;
      case '1':
        viewport.fitGraph();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (
      drag.current ||
      event.button !== 0 ||
      !event.isPrimary ||
      connectTarget ||
      !(event.target as Element).closest('[data-drag-handle]')
    )
      return;
    const button = event.currentTarget;
    const id = button.dataset.workflowNode;
    const origin = id && positions.get(id);
    if (!id || !origin) return;

    button.setPointerCapture(event.pointerId);
    drag.current = {
      id,
      pointer: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      zoom,
      origin,
    };
  }
  function moveWithKeys(event: KeyboardEvent<HTMLButtonElement>) {
    if (!event.altKey || connectTarget) return;
    const delta = arrowSteps[event.key];
    const id = event.currentTarget.dataset.workflowNode;
    const origin = id && positions.get(id);
    if (!delta || !id || !origin) return;

    event.preventDefault();
    move(id, { x: origin.x + delta.x, y: origin.y + delta.y });
  }

  function endDrag() {
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    dragFrame.current = null;
    drag.current = null;
    setPreview(undefined);
  }
  function cancelDrag(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointer === event.pointerId) endDrag();
  }

  function motion(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (!(event.buttons & 1)) {
      endDrag();
      return;
    }
    const point = dragPosition(active, event);
    if (!point) return;
    active.point = point;
    if (dragFrame.current !== null) return;
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = null;
      if (active.point) setPreview({ id: active.id, zoom: active.zoom, point: active.point });
    });
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    const last = dragPosition(active, event);
    if (last && (last.x !== active.origin.x || last.y !== active.origin.y)) move(active.id, last);
    endDrag();
  }
  const latestCardHandlers = useRef<WorkflowCardHandlers>({});
  useLayoutEffect(() => {
    latestCardHandlers.current = {
      onClick(event) {
        const id = event.currentTarget.dataset.workflowNode;
        if (id) (connectTarget ?? select)(id);
      },
      onDoubleClick(event) {
        const id = event.currentTarget.dataset.workflowNode;
        if (id && !connectTarget && !id.startsWith('@group:')) focusStep(positions.get(id), 1);
      },
      onKeyDown(event) {
        moveWithKeys(event);
        if (!event.defaultPrevented) zoomShortcut(event);
      },
      onPointerDown: begin,
      onPointerMove: motion,
      onPointerUp: finish,
      onPointerCancel: cancelDrag,
      onLostPointerCapture: cancelDrag,
    };
  });

  // Keep the callbacks on the memoized cards stable as the viewport moves.
  const cardHandlers = useMemo<WorkflowCardHandlers>(() => ({
    onClick: event => latestCardHandlers.current.onClick?.(event),
    onDoubleClick: event => latestCardHandlers.current.onDoubleClick?.(event),
    onKeyDown: event => latestCardHandlers.current.onKeyDown?.(event),
    onPointerDown: event => latestCardHandlers.current.onPointerDown?.(event),
    onPointerMove: event => latestCardHandlers.current.onPointerMove?.(event),
    onPointerUp: event => latestCardHandlers.current.onPointerUp?.(event),
    onPointerCancel: event => latestCardHandlers.current.onPointerCancel?.(event),
    onLostPointerCapture: event => latestCardHandlers.current.onLostPointerCapture?.(event),
  }), []);

  return (
    <div className="wf-canvas-shell">
      <div
        ref={canvas}
        className="wf-canvas"
        role="region"
        aria-label="Workflow canvas"
        aria-keyshortcuts="= - 0 1"
        title="Ctrl or ⌘ + wheel to zoom. Right-drag to pan. Drag a step by its grip to move it."
        {...pan}
        onContextMenu={(event) => {
          if (event.button === 2) event.preventDefault();
        }}
      >
        <div
          className="wf-scroll-world"
          style={{
            width: 2 * area.width + Math.max(area.width, width * zoom),
            height: 2 * area.height + Math.max(area.height, height * zoom),
          }}
        >
          <div
            className="wf-scale-area"
            data-moving={preview ? true : undefined}
            style={{
              width: width * zoom,
              height: height * zoom,
              left: area.width + Math.max(0, (area.width - width * zoom) / 2),
              top: area.height + Math.max(0, (area.height - height * zoom) / 2),
            }}
          >
            <div
              ref={viewport.plane}
              className="wf-plane"
              role="group"
              aria-label="Workflow steps"
              style={{ width, height, transform: 'scale(' + zoom + ')' }}
            >
              <WorkflowCanvasScene
                handlers={cardHandlers}
                graph={graph}
                selected={selected}
                connecting={!!connectTarget}
                positions={positions}
                incoming={incoming}
                outlets={outlets}
                wires={wires}
                width={width}
                height={height}
                minX={minX}
                minY={minY}
              />
            </div>
          </div>
        </div>
      </div>
      {zoom < 0.5 && (
        <WorkflowOverviewCaption canvas={canvas} selectedNode={selectedNode} />
      )}
      <div className="wf-zoom" role="group" aria-label="Canvas zoom">
        <button
          type="button"
          onKeyDown={zoomShortcut}
          aria-label="Zoom out"
          title="Zoom out"
          disabled={zoom <= viewport.minimum}
          onClick={() => viewport.zoomBy(1 / 1.25)}
        >
          <RemoveRoundedIcon fontSize="small" />
        </button>
        <button
          type="button"
          onKeyDown={zoomShortcut}
          className="wf-reset-zoom"
          aria-label="Read at 100% zoom"
          title="Read the selected step at 100% zoom (0)"
          onClick={() => focusStep(selectedPosition ?? entry, 1)}
          disabled={!selectedPosition && !entry}
        >
          <span className="wf-zoom-value" aria-label="Zoom level">{Math.round(zoom * 100)}%</span>
          {zoom < 0.5 && <span className="wf-read-zoom">Read at 100%</span>}
        </button>
        <button
          type="button"
          onKeyDown={zoomShortcut}
          aria-label="Fit graph to canvas"
          title="Fit graph to canvas (1)"
          onClick={viewport.fitGraph}
        >
          <FitScreenRoundedIcon fontSize="small" />
        </button>
        <button
          type="button"
          onKeyDown={zoomShortcut}
          aria-label="Center selected step"
          title="Center selected step at a readable zoom"
          disabled={!selectedPosition}
          onClick={() => focusStep(selectedPosition)}
        >
          <MyLocationRoundedIcon fontSize="small" />
        </button>
        <button
          type="button"
          onKeyDown={zoomShortcut}
          aria-label="Zoom in"
          title="Zoom in"
          disabled={zoom >= viewport.maximum}
          onClick={() => viewport.zoomBy(1.25)}
        >
          <AddRoundedIcon fontSize="small" />
        </button>
      </div>
    </div>
  );
}

function dragPosition(drag: NodeDrag, event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
  const dx = event.clientX - drag.clientX;
  const dy = event.clientY - drag.clientY;
  if (!drag.point && Math.hypot(dx, dy) < 6) return undefined;
  return {
    x: Math.round(drag.origin.x + dx / drag.zoom),
    y: Math.round(drag.origin.y + dy / drag.zoom),
  };
}

const arrowSteps: Record<string, WorkflowPosition> = {
  ArrowLeft: { x: -16, y: 0 },
  ArrowRight: { x: 16, y: 0 },
  ArrowUp: { x: 0, y: -16 },
  ArrowDown: { x: 0, y: 16 },
};
