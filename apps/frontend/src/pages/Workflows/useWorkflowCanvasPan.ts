import { useRef } from 'react';
import type { PointerEvent } from 'react';

export function useWorkflowCanvasPan() {
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId !== drag.current?.id) return;
    const element = event.currentTarget;
    drag.current = null;
    delete element.dataset.panning;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 2 || event.buttons !== 2 || drag.current) return;
    const element = event.currentTarget;
    event.preventDefault();
    event.stopPropagation();
    element.setPointerCapture(event.pointerId);
    element.dataset.panning = 'true';
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop,
    };
  }

  function motion(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    if (!(event.buttons & 2)) return finish(event);
    event.currentTarget.scrollLeft = active.left + active.x - event.clientX;
    event.currentTarget.scrollTop = active.top + active.y - event.clientY;
  }

  return {
    onPointerDownCapture: begin,
    onPointerMoveCapture: motion,
    onPointerUpCapture: finish,
    onPointerCancelCapture: finish,
    onLostPointerCapture: finish,
  };
}
