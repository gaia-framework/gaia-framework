import { useCallback, type RefObject } from 'react';

function scrolls(overflow: string) {
  return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
}

// Some browsers skip scroll regions with interactive children. Include them in
// keyboard navigation only when there is content a keyboard user can scroll.
export function scrollRegion(node: HTMLElement | null) {
  if (!node) return;

  let frame = 0;
  function measure() {
    frame = 0;
    if (!node?.isConnected) return;

    const style = getComputedStyle(node);
    const horizontal = scrolls(style.overflowX) && node.scrollWidth > node.clientWidth;
    const vertical = scrolls(style.overflowY) && node.scrollHeight > node.clientHeight;
    const index = horizontal || vertical ? 0 : -1;
    if (node.tabIndex !== index) node.tabIndex = index;
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(measure);
  }

  // Fixed-height output can grow without resizing the viewport. Batch streamed
  // text, expanded details and media loads into at most one read per frame.
  const resize = new ResizeObserver(schedule);
  const content = new MutationObserver(schedule);
  resize.observe(node);
  content.observe(node, { childList: true, characterData: true, subtree: true });
  node.addEventListener('load', schedule, true);
  node.addEventListener('toggle', schedule, true);

  return () => {
    resize.disconnect();
    content.disconnect();
    node.removeEventListener('load', schedule, true);
    node.removeEventListener('toggle', schedule, true);
    cancelAnimationFrame(frame);
  };
}

// Keep the object ref for scroll restoration and programmatic focus. React 19
// runs the callback cleanup when conditional panels and dialogs move or close.
export function useScrollRegion<T extends HTMLElement>(element: RefObject<T | null>) {
  return useCallback(
    (node: T | null) => {
      element.current = node;
      if (!node) return;

      node.tabIndex = -1;
      const detach = scrollRegion(node);
      return () => {
        detach?.();
        element.current = null;
      };
    },
    [element],
  );
}
