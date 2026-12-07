import { useEffect, useState, type RefObject } from 'react';
import type { WorkflowNode } from '@gaia-framework/browser-sdk';
import { stepKinds } from './workflowGraph';

interface Props {
  canvas: RefObject<HTMLDivElement | null>;
  selectedNode?: WorkflowNode;
}

export function WorkflowOverviewCaption({ canvas, selectedNode }: Props) {
  const [pointedTitle, setPointedTitle] = useState('');

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;

    function titleOf(target: EventTarget | null) {
      return target instanceof Element ? target.closest<HTMLButtonElement>('[data-workflow-node]')?.title || '' : '';
    }

    function hover(event: PointerEvent) {
      setPointedTitle(event.buttons ? '' : titleOf(event.target));
    }

    function focus(event: FocusEvent) {
      setPointedTitle(titleOf(event.target));
    }

    function leave() {
      setPointedTitle('');
    }

    element.addEventListener('pointerover', hover);
    element.addEventListener('pointerleave', leave);
    element.addEventListener('pointerdown', leave);
    element.addEventListener('focusin', focus);
    element.addEventListener('focusout', leave);
    return () => {
      element.removeEventListener('pointerover', hover);
      element.removeEventListener('pointerleave', leave);
      element.removeEventListener('pointerdown', leave);
      element.removeEventListener('focusin', focus);
      element.removeEventListener('focusout', leave);
    };
  }, [canvas]);

  const selectedTitle = selectedNode && (selectedNode.label || stepKinds[selectedNode.kind] || selectedNode.id);
  const title = pointedTitle || selectedTitle;
  return title ? <div className="wf-overview-caption" aria-hidden="true">{title}</div> : null;
}
