import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type ZoomMode = number | 'fit' | 'readable';

const maximum = 3;
const minimumReadable = 0.8;

// Keep the selected step in view across an outline switch, dialog reparenting or a resize.
function scrollOffset(size: number, worldSize: number, position: number, scale: number, inset = 0) {
  const overflow = Math.max(0, worldSize * scale - size);
  if (overflow === 0) return size;
  return size + Math.min(overflow + inset, Math.max(0, position * scale - size / 2));
}

export function useWorkflowCanvasZoom(
  canvas: RefObject<HTMLDivElement | null>,
  area: Size,
  bounds: Size,
  subject: Point,
  expanded: boolean,
  initialFit: boolean,
) {
  const plane = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<ZoomMode>(initialFit ? 'fit' : 'readable');
  const anchor = useRef<{ client: Point; world: Point; target: number } | null>(null);
  const fit = area.width && area.height ? Math.min(1, area.width / bounds.width, area.height / bounds.height) : 1;
  const minimum = Math.min(0.04, fit);
  const zoom = typeof mode === 'number' ? mode : mode === 'fit' ? fit : Math.max(fit, minimumReadable);
  const view = useRef({ zoom, minimum, subject, mode, bounds });
  useLayoutEffect(() => {
    view.current = { zoom, minimum, subject, mode, bounds };
  });

  const scaleAt = useCallback((factor: number, client: Point) => {
    const element = plane.current;
    if (!element) return;
    const current = view.current;
    const target = Math.min(maximum, Math.max(current.minimum, (anchor.current?.target ?? current.zoom) * factor));
    if (target === current.zoom) {
      if (anchor.current) {
        anchor.current = null;
        setMode(target);
      }
      return;
    }
    const rect = element.getBoundingClientRect();
    anchor.current = {
      client,
      world: { x: (client.x - rect.left) / current.zoom, y: (client.y - rect.top) / current.zoom },
      target,
    };
    setMode(target);
  }, []);

  // A non-passive listener keeps browser page zoom outside the designer independent.
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return;
      event.preventDefault();
      if (event.buttons) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      const delta = Math.max(-320, Math.min(320, event.deltaY * unit));
      scaleAt(Math.exp(-delta * 0.0022), { x: event.clientX, y: event.clientY });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [canvas, scaleAt]);

  useLayoutEffect(() => {
    const point = anchor.current;
    const element = canvas.current;
    if (!point || !element || !plane.current) return;
    const rect = plane.current.getBoundingClientRect();
    element.scrollLeft += rect.left + point.world.x * zoom - point.client.x;
    element.scrollTop += rect.top + point.world.y * zoom - point.client.y;
    anchor.current = null;
  }, [canvas, mode, zoom]);

  useLayoutEffect(() => {
    // Reparenting into the expanded dialog resets native scroll offsets after layout.
    const frame = requestAnimationFrame(() => {
      const element = canvas.current;
      if (!element) return;
      const { zoom: scale, subject: point, bounds: world } = view.current;
      element.scrollLeft = scrollOffset(area.width, world.width, point.x, scale);
      // Leave room for the floating zoom controls below the last row.
      element.scrollTop = scrollOffset(area.height, world.height, point.y, scale, 56);
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, area.width, area.height, expanded]);

  function zoomBy(factor: number) {
    const rect = canvas.current?.getBoundingClientRect();
    if (rect) scaleAt(factor, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }

  function focus(world: Point, target = Math.max(minimumReadable, zoom)) {
    const element = canvas.current;
    const planeElement = plane.current;
    if (!element || !planeElement) return;

    const rect = element.getBoundingClientRect();
    const client = { x: rect.left + element.clientWidth / 2, y: rect.top + element.clientHeight / 2 };
    if (target === zoom) {
      anchor.current = null;
      const origin = planeElement.getBoundingClientRect();
      element.scrollLeft += origin.left + world.x * zoom - client.x;
      element.scrollTop += origin.top + world.y * zoom - client.y;
    } else {
      anchor.current = { client, world, target };
      setMode(target);
    }
  }

  function fitGraph() {
    anchor.current = null;
    setMode('fit');
    if (canvas.current) {
      canvas.current.scrollLeft = area.width;
      canvas.current.scrollTop = area.height;
    }
  }

  return { plane, zoom, minimum, maximum, zoomBy, fitGraph, focus };
}
