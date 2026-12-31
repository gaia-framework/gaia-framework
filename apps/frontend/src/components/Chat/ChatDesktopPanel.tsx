import { useId, useLayoutEffect, useRef, useState } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import type { WorkspaceDesktopClient } from '../../hooks/computers/useWorkspaceDesktop';
import { useTheme } from '../../hooks/useTheme';
import { WorkspaceDesktop } from '../../pages/Computers/components/WorkspaceDesktop';

const minWidth = 32;
const maxWidth = 70;
const clamp = (width: number) => Math.max(minWidth, Math.min(maxWidth, width));

interface Props {
  id: string;
  workspaceId: string;
  expectedParentRunId: string;
  expectedGeneration: number;
  client: WorkspaceDesktopClient;
  suspended: boolean;
  onClose: () => void;
}

export function ChatDesktopPanel({ id, workspaceId, expectedParentRunId, expectedGeneration, client, suspended, onClose }: Readonly<Props>) {
  const title = useId();
  const { theme } = useTheme();
  const [width, setWidth] = useState(55);
  const [expanded, setExpanded] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const liveClose = useRef<HTMLButtonElement>(null);
  const reconnectClose = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    // Opening transfers keyboard focus from the launcher. Reconnection keeps chat focus
    // with the user if they moved there while the desktop was unavailable.
    const active = document.activeElement;
    if (active === document.body || active?.getAttribute('aria-controls') === id || pane.current?.contains(active)) {
      (suspended ? reconnectClose : liveClose).current?.focus({ preventScroll: true });
    }
  }, [id, suspended]);

  return <aside id={id} ref={pane} aria-labelledby={title} style={{ width: width + '%' }}
    className={`chat-desktop-pane ${theme}${expanded ? ' is-expanded' : ''}`}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.stopPropagation();
      if (expanded) setExpanded(false);
      else onClose();
    }}>
    {!expanded && <hr className="chat-desktop-resizer" tabIndex={0}
      aria-label="Resize Computer desktop" aria-orientation="vertical" aria-controls={id}
      aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={width} aria-valuetext={width + '%'}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const layout = event.currentTarget.closest('.chat-desktop-layout')?.getBoundingClientRect();
        if (layout?.width) setWidth(clamp(Math.round(100 * (layout.right - event.clientX) / layout.width)));
      }}
      onKeyDown={event => {
        const next = { ArrowLeft: width + 2, ArrowRight: width - 2, Home: minWidth, End: maxWidth }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        setWidth(clamp(next));
      }} />}
    {suspended && <header className="chat-desktop-header">
      <h2 id={title}>Computer desktop</h2>
      <button className="chat-desktop-close" type="button" aria-label="Close Computer desktop"
        onClick={onClose} ref={reconnectClose}><CloseIcon /></button>
    </header>}
    {suspended && <output className="chat-desktop-reconnecting"><strong>Reconnecting to your Computer…</strong>
      <span>Input will resume when GAIA verifies this workspace.</span></output>}
    <div className="chat-desktop-body" hidden={suspended} inert={suspended}>
      <WorkspaceDesktop workspaceId={workspaceId} expectedParentRunId={expectedParentRunId} client={client}
        panelHeader={{ titleId: title, onClose, closeButton: liveClose }} expectedGeneration={expectedGeneration} suspended={suspended} previewOnOpen expanded={expanded} onExpandedChange={setExpanded} />
    </div>
  </aside>;
}
