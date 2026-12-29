import { useEffect, useRef, useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import type { VoiceSessionSummary } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { VoiceSessionRecordings } from './VoiceSessionRecordings';
import { useTheme } from '../../../hooks/useTheme';
import HistoryOutlinedIcon from '@mui/icons-material/HistoryOutlined';
import { Tooltip } from '@mui/material';

/** Call discovery does not depend on whether a provider produced any caption text. */
export function VoiceConversationHistory({ conversationId, fallbackSessionIds = [] }: Readonly<{
  conversationId: string; fallbackSessionIds?: string[];
}>) {
  const { realtimeService } = useServices();
  const { theme } = useTheme();
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<VoiceSessionSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const load = async (before?: string) => {
    pending.current?.abort();
    const request = new AbortController(); pending.current = request;
    setBusy(true); setError(undefined);
    try {
      const page = await realtimeService.listVoiceSessions(conversationId, before, request.signal);
      if (request.signal.aborted) return;
      if (page.sessions.some(session => session.conversationId !== conversationId)) throw new Error('Call ownership mismatch');
      setSessions(previous => [...new Map((before ? [...previous, ...page.sessions] : page.sessions).map(session => [session.sessionId, session])).values()]);
      setNextCursor(page.nextCursor);
    } catch { if (!request.signal.aborted) setError('Call history is temporarily unavailable.'); }
    finally { if (!request.signal.aborted) setBusy(false); }
  };
  const ids = [...new Set([...sessions.map(session => session.sessionId), ...fallbackSessionIds])];
  const selectedId = selected && ids.includes(selected) ? selected : ids[0];
  const current = sessions.find(session => session.sessionId === selectedId);
  return <>
    <Tooltip title="Call recordings">
      <button type="button" className="icon-button" aria-label="Call recordings"
        onClick={() => { setOpen(true); void load(); }}><HistoryOutlinedIcon /></button>
    </Tooltip>
    <Modal aria-labelledby="voiceconversationhistory-call-recordings" show={open} onHide={() => { setOpen(false); pending.current?.abort(); }} centered size="lg" scrollable
      dialogClassName={`custom-modal voice-recordings-modal ${theme}`}>
      <Modal.Header closeButton><Modal.Title id="voiceconversationhistory-call-recordings">Call recordings</Modal.Title></Modal.Header>
      <Modal.Body>
    {error && <div role="alert">{error}</div>}
    <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => void load()}>Refresh calls</Button>
    {!busy && ids.length === 0 && <p>No saved Live calls in this conversation.</p>}
    {ids.length > 0 && <Form.Select aria-label="Recorded call" value={selectedId} onChange={event => setSelected(event.target.value)}>
    {ids.map(id => {
      const session = sessions.find(item => item.sessionId === id);
      return <option key={id} value={id}>
        {session ? `${new Date(session.startedAt).toLocaleString()} · ${session.status}` : 'Saved voice call'}
      </option>;
    })}</Form.Select>}
    {nextCursor && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => void load(nextCursor)}>Older calls</Button>}
    {open && selectedId && <VoiceSessionRecordings key={selectedId} sessionId={selectedId}
      active={Boolean(current && ['active', 'connecting', 'closing'].includes(current.status))} />}
      </Modal.Body>
    </Modal>
  </>;
}
