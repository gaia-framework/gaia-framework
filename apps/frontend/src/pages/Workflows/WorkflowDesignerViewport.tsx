import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

interface Props {
  expanded: boolean;
  collapse: () => void;
  children: ReactNode;
}

/** Move one mounted editor between the page and the modal so selection and unfinished field edits survive. */
export function WorkflowDesignerViewport({ expanded, collapse, children }: Readonly<Props>) {
  const inline = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [surface] = useState(() => document.createElement('div'));

  useLayoutEffect(() => {
    const dialog = modal.current!;
    const destination = expanded ? dialog : inline.current!;
    destination.appendChild(surface);
    if (expanded) {
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute('open', '');
      surface.querySelector<HTMLButtonElement>('[data-designer-expand]')?.focus();
    }
    return () => {
      if (expanded) {
        if (dialog.close) dialog.close();
        else dialog.removeAttribute('open');
      }
    };
  }, [expanded, surface]);

  return (
    <>
      <div ref={inline} />
      <dialog
        ref={modal}
        className="wf-expanded"
        aria-label="Expanded workflow designer"
        onCancel={(event) => {
          event.preventDefault();
          collapse();
        }}
      />
      {createPortal(children, surface)}
    </>
  );
}
