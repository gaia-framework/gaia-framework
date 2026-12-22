import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import PublicIcon from '@mui/icons-material/Public';
import { Button, IconButton, Menu, MenuItem } from '@mui/material';
import type { MessageWebSources } from '@gaia-framework/browser-sdk';
import { VoiceRecordingsButton } from './Voice/VoiceRecordingsButton';
import { getViewableWebSources } from '../../utils/messageWebSources';
import { useTheme } from '../../hooks/useTheme';
import { InspectConversation } from './Runs/ConversationInspectionHost';
import { useRunInspection } from './Runs/RunInspectionHost';
import { MessageSourcesPanel } from './MessageSourcesPanel';
import './MessageMoreActions.css';

interface AudioActions {
  readonly openRecordings: () => void;
  readonly saveAudio: () => void;
  readonly exporting: boolean;
}

export function MessageMoreActions({ conversationId, webSources, sessionId, entryId, runId }: Readonly<{
  conversationId?: string;
  runId?: string;
  webSources?: MessageWebSources;
  sessionId?: string;
  entryId?: string;
}>) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const inspectConversation = useContext(InspectConversation);
  const { inspect, dialog, trigger } = useRunInspection(runId);
  const { theme } = useTheme();
  const id = useId();
  const sources = getViewableWebSources(webSources);

  const opener = useRef<HTMLElement | null>(null);
  const restoreSourcesFocus = useCallback(() => opener.current?.focus(), []);
  const closeSources = useCallback(() => {
    setSourcesOpen(false);
    opener.current?.focus();
  }, []);

  useEffect(() => {
    if (!sourcesOpen) return;

    const closeOtherPanel = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) setSourcesOpen(false);
    };

    window.addEventListener('message-sources-open', closeOtherPanel);

    return () => window.removeEventListener('message-sources-open', closeOtherPanel);
  }, [id, sourcesOpen]);

  const openSources = (trigger: HTMLElement | null) => {
    opener.current = trigger;
    window.dispatchEvent(new CustomEvent('message-sources-open', { detail: id }));
    setSourcesOpen(true);
  };

  if (!sources.length && !sessionId && !runId) return null;

  const closeMenu = (action: () => void) => {
    setAnchor(null);
    action();
  };

  const renderMenu = (audio?: AudioActions) => <>
    <IconButton ref={trigger} size="small" className="message-more-trigger" color="inherit" aria-label="More" title="More" aria-haspopup="menu"
      aria-controls={anchor ? `${id}-menu` : undefined} aria-expanded={Boolean(anchor)}
      onClick={event => setAnchor(event.currentTarget)}>
      <MoreHorizIcon fontSize="small" />
    </IconButton>
    {anchor && <Menu id={`${id}-menu`} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
      slotProps={{ paper: { className: `message-source-surface message-more-menu ${theme}` }, list: { 'aria-label': 'Message actions' } }}>
      {runId && <MenuItem onClick={() => closeMenu(() => inspect(runId))}>Inspect run</MenuItem>}
      {conversationId && inspectConversation && (
        <MenuItem onClick={() => closeMenu(() => inspectConversation(conversationId))}>Inspect conversation</MenuItem>
      )}
      {audio && entryId && <MenuItem disabled={audio.exporting} onClick={() => closeMenu(audio.saveAudio)}>Export message audio</MenuItem>}
      {audio && <MenuItem onClick={() => closeMenu(audio.openRecordings)}>Call recordings &amp; export</MenuItem>}
    </Menu>}
  </>;

  return <>
    {sessionId && <VoiceRecordingsButton sessionId={sessionId} entryId={entryId} compact renderTrigger={renderMenu} />}
    {!sessionId && runId && renderMenu()}
    {dialog}
    {sources.length > 0 && <Button className="message-sources-shortcut" color="inherit" size="small"
      startIcon={<PublicIcon fontSize="small" />} aria-expanded={sourcesOpen}
      aria-controls={sourcesOpen ? `${id}-sources` : undefined}
      onClick={event => openSources(event.currentTarget)}>Sources · {sources.length}</Button>}
    {sources.length > 0 && <MessageSourcesPanel open={sourcesOpen} onClose={closeSources} onExited={restoreSourcesFocus} sources={sources} theme={theme} id={id} />}
  </>;
}
