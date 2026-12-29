import { useCallback, useId, useState } from 'react';
import Modal from '@mui/material/Modal';
import CloseIcon from '@mui/icons-material/Close';
import { useTheme } from '../../../hooks/useTheme';
import type { WorkspaceDesktopClient } from '../../../hooks/computers/useWorkspaceDesktop';
import { WorkspaceDesktop } from './WorkspaceDesktop';
import '../../../components/Chat/ChatWorkspaceDesktop.css';

interface DesktopDialogProps {
  id?: string;
  workspaceId: string;
  expectedParentRunId?: string;
  client: WorkspaceDesktopClient;
  onClose: () => void;
}

export function WorkspaceDesktopDialog({ id, workspaceId, expectedParentRunId, client, onClose }: Readonly<DesktopDialogProps>) {
  const titleId = useId();
  const { theme } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const focusClose = useCallback((button: HTMLButtonElement | null) => button?.focus({ preventScroll: true }), []);

  return <Modal open onClose={(_event, reason) => {
    if (reason === 'escapeKeyDown' && expanded) setExpanded(false);
    else onClose();
  }} className={`chat-desktop-modal ${theme}${expanded ? ' is-expanded' : ''}`}>
    <dialog open className="chat-desktop-dialog" id={id} aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <header className="chat-desktop-header">
        <h2 id={titleId}>Computer desktop</h2>
        <button type="button" className="chat-desktop-close" onClick={onClose} aria-label="Close Computer desktop" ref={focusClose}><CloseIcon /></button>
      </header>
      <div className="chat-desktop-body"><WorkspaceDesktop workspaceId={workspaceId} expectedParentRunId={expectedParentRunId}
        client={client} previewOnOpen expanded={expanded} onExpandedChange={setExpanded} /></div>
    </dialog>
  </Modal>;
}
