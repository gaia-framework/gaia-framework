import { useId, useRef } from 'react';
import { Button, Form } from 'react-bootstrap';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import { useVoiceInputDraft } from '../../../hooks/voice/useVoiceInputDraft';

export function LiveVoiceInput({ live, ready }: Readonly<{ live: ReturnType<typeof useLiveVoiceProtocol>; ready: boolean }>) {
  const draft = useVoiceInputDraft(live.sessionId, ready, live.sendText);
  const busy = draft.busy || live.pendingText;
  const file = useRef<HTMLInputElement>(null);
  const inputId = useId();
  return <Form onSubmit={event => { event.preventDefault(); void draft.submit(); }} className="voice-input-form">
    <Form.Label htmlFor={inputId}>Add to the conversation</Form.Label>
    <Form.Control id={inputId} as="textarea" rows={2} value={draft.text} onChange={event => draft.setText(event.target.value)} disabled={busy}
      placeholder="Message, correction, or question about an image" aria-label="Message or correction" />
    <input ref={file} hidden type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={!ready || busy}
      aria-label="Attach images to voice conversation" onChange={event => {
        const input = event.currentTarget as HTMLInputElement;
        void draft.attach(Array.from(input.files ?? [])); input.value = '';
      }} />
    {draft.images.map(image => <div key={image.mediaId}>{image.name}{' '}
      <Button size="sm" variant="link" disabled={busy} onClick={() => draft.remove(image.mediaId)} aria-label={`Remove ${image.name}`}>Remove</Button>
    </div>)}
    <div className="voice-input-actions">
      <Button size="sm" variant="outline-secondary" disabled={!ready || busy} onClick={() => file.current?.click()}><AttachFileIcon fontSize="small" /> Attach images</Button>
      <Button size="sm" type="submit" disabled={!ready || busy || (!draft.text.trim() && !draft.images.length)}>{busy ? 'Sending…' : 'Send'}</Button>
    </div>
    {draft.error && <div role="alert">{draft.error}</div>}
  </Form>;
}
