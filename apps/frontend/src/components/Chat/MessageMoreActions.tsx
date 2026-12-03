import { useCallback, useEffect, useId, useRef, useState } from 'react';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import PublicIcon from '@mui/icons-material/Public';
import { Button, IconButton, Menu, MenuItem } from '@mui/material';
import type { MessageWebSources } from '@gaia-framework/browser-sdk';
import { VoiceRecordingsButton } from './Voice/VoiceRecordingsButton';
import { getViewableWebSources } from '../../utils/messageWebSources';
import { useTheme } from '../../hooks/useTheme';
import { MessageSourcesPanel } from './MessageSourcesPanel';
import './MessageMoreActions.css';

interface AudioActions {
  readonly openRecordings: () => void;
  readonly saveAudio: () => void;
  readonly exporting: boolean;
}

export function MessageMoreActions({ webSources, sessionId, entryId }: Readonly<{
  webSources?: MessageWebSources;
  sessionId?: string;
  entryId?: string;
}>) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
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
    const closeOtherPanel = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) setSourcesOpen(false);
    };

    window.addEventListener('message-sources-open', closeOtherPanel);

    return () => window.removeEventListener('message-sources-open', closeOtherPanel);
  }, [id]);

  const openSources = (trigger: HTMLElement | null) => {
    opener.current = trigger;
    window.dispatchEvent(new CustomEvent('message-sources-open', { detail: id }));
    setSourcesOpen(true);
  };

  if (!sources.length && !sessionId) return null;

  const closeMenu = (action: () => void) => {
    setAnchor(null);
    action();
  };

  const renderMenu = (audio: AudioActions) => <>
    <IconButton size="small" className="message-more-trigger" color="inherit" aria-label="More" title="More" aria-haspopup="menu"
      aria-controls={anchor ? `${id}-menu` : undefined} aria-expanded={Boolean(anchor)}
      onClick={event => setAnchor(event.currentTarget)}>
      <MoreHorizIcon fontSize="small" />
    </IconButton>
    <Menu id={`${id}-menu`} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
      slotProps={{ paper: { className: `message-source-surface message-more-menu ${theme}` }, list: { 'aria-label': 'Message actions' } }}>
      {entryId && <MenuItem disabled={audio.exporting} onClick={() => closeMenu(audio.saveAudio)}>Export message audio</MenuItem>}
      <MenuItem onClick={() => closeMenu(audio.openRecordings)}>Call recordings &amp; export</MenuItem>
    </Menu>
  </>;

  return <>
    {sessionId && <VoiceRecordingsButton sessionId={sessionId} entryId={entryId} compact renderTrigger={renderMenu} />}
    {sources.length > 0 && <Button className="message-sources-shortcut" color="inherit" size="small"
      startIcon={<PublicIcon fontSize="small" />} aria-expanded={sourcesOpen}
      aria-controls={sourcesOpen ? `${id}-sources` : undefined}
      onClick={event => openSources(event.currentTarget)}>Sources · {sources.length}</Button>}
    <MessageSourcesPanel open={sourcesOpen} onClose={closeSources} onExited={restoreSourcesFocus} sources={sources} theme={theme} id={id} />
  </>;
}
