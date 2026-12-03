import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Link, List, ListItem, Paper, Portal, Typography, useMediaQuery } from '@mui/material';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import CloseIcon from '@mui/icons-material/Close';
import PublicIcon from '@mui/icons-material/Public';
import type { getViewableWebSources } from '../../utils/messageWebSources';

function SourceSiteIcon({ faviconUrl }: Readonly<{ faviconUrl?: string }>) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  return <span className="message-source-icon" aria-hidden="true">
    {!loaded && <PublicIcon fontSize="inherit" />}
    {faviconUrl && !failed && <img src={faviconUrl} alt="" width={20} height={20}
      loading="lazy" decoding="async" referrerPolicy="no-referrer" crossOrigin="anonymous"
      className={loaded ? 'is-loaded' : undefined}
      onLoad={() => setLoaded(true)} onError={() => {
        setFailed(true);
        setLoaded(false);
      }} />}
  </span>;
}

export function MessageSourcesPanel({ open, onClose, onExited, sources, theme, id }: Readonly<{
  open: boolean;
  onClose: () => void;
  onExited: () => void;
  sources: ReturnType<typeof getViewableWebSources>;
  theme: string;
  id: string;
}>) {
  const desktop = useMediaQuery('(min-width: 1024px)');
  const focusPanel = useCallback((node: HTMLDivElement | null) => node?.focus(), []);

  useEffect(() => {
    if (!open || !desktop) return;

    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    };

    document.addEventListener('keydown', escape);

    return () => document.removeEventListener('keydown', escape);
  }, [open, desktop, onClose]);

  const content = <>
    <div className="message-sources-header">
      <DialogTitle id={`${id}-sources-title`}>Sources</DialogTitle>
      <IconButton className="message-sources-close" color="inherit" aria-label="Close sources" title="Close sources" onClick={onClose}>
        <CloseIcon fontSize="small" />
      </IconButton>
    </div>
    <DialogContent dividers>
      {([true, false] as const).map(cited => {
        const group = sources.filter(source => Boolean(source.citedInAnswer) === cited);

        return group.length > 0 && <section key={String(cited)} className="message-sources-group" aria-label={cited ? 'Cited in answer' : 'Other retrieved sources'}>
          <Typography variant="subtitle2" component="h3">{cited ? 'Cited in answer' : 'Other retrieved sources'}</Typography>
          <List dense disablePadding>
            {group.map(source => <ListItem key={source.url} disableGutters className="message-source-row">
              <SourceSiteIcon key={source.faviconUrl ?? 'globe'} faviconUrl={source.faviconUrl} />
              <div className="message-source-text">
                <Link href={source.url} target="_blank" rel="noopener noreferrer" className="message-source-link">
                  <span>{source.title?.trim() || source.domain}</span>
                  <OpenInNewIcon fontSize="inherit" aria-hidden="true" />
                </Link>
                <Typography variant="caption" component="div" className="message-source-detail">
                  {source.domain} · {source.observedKind === 'search_result' ? 'Search result' : 'Opened'}
                </Typography>
              </div>
            </ListItem>)}
          </List>
        </section>;
      })}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
  </>;

  if (desktop) return open && <Portal>
    <Paper ref={focusPanel} tabIndex={-1} id={`${id}-sources`} role="complementary" aria-labelledby={`${id}-sources-title`}
      className={`message-source-surface message-sources-panel message-sources-sidebar ${theme}`}>
      {content}
    </Paper>
  </Portal>;

  return <Dialog open={open} onClose={onClose} aria-labelledby={`${id}-sources-title`} fullWidth maxWidth={false}
    className="message-sources-sheet-root"
    slotProps={{ transition: { onExited }, paper: { id: `${id}-sources`, className: `message-source-surface message-sources-panel message-sources-sheet ${theme}` } }}>
    {content}
  </Dialog>;
}
