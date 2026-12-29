import { useEffect, useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import type { VoicePendingRequest, VoiceRequestAnswer, VoiceRequestDecision } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { mergeVoiceRequests } from '../../../utils/voice/voiceRequests';

type PendingCommand = { kind: 'answer'; input: VoiceRequestAnswer } | { kind: 'cancel'; input: VoiceRequestDecision };

function readCommand(key: string): PendingCommand | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as PendingCommand | null;
    return value && ['answer', 'cancel'].includes(value.kind) && value.input?.commandId
      && Number.isInteger(value.input.expectedRevision) ? value : undefined;
  } catch { return undefined; }
}

export function VoicePendingRequestCard({ sessionId, request, changed, questionInCaption = false }: Readonly<{
  sessionId: string; request: VoicePendingRequest; changed(): void; questionInCaption?: boolean;
}>) {
  const { realtimeService } = useServices(); const titleId = useId();
  const key = `gaia:voice-request-command:${sessionId}:${request.id}`;
  const [answer, setAnswer] = useState('');
  const [pending, setPending] = useState(() => readCommand(key));
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState<number>();
  useEffect(() => { setAnswer(''); setSubmitted(undefined); }, [request.question?.id]);
  const waiting = submitted !== undefined && request.revision <= submitted;
  const send = async (kind: 'answer' | 'cancel') => {
    const command: PendingCommand = pending ?? (kind === 'answer'
      ? { kind, input: { commandId: crypto.randomUUID(), expectedRevision: request.revision, questionId: request.question!.id, text: answer } }
      : { kind, input: { commandId: crypto.randomUUID(), expectedRevision: request.revision } });
    setBusy(true); setError(undefined); setPending(command);
    try {
      localStorage.setItem(key, JSON.stringify(command));
      const receipt = command.kind === 'answer'
        ? await realtimeService.answerVoiceRequest(sessionId, request.id, command.input)
        : await realtimeService.cancelVoiceRequest(sessionId, request.id, command.input);
      localStorage.removeItem(key); setPending(undefined);
      setSubmitted(command.kind === 'answer' ? receipt.request.revision : undefined); changed();
    } catch (failure) {
      const status = (failure as { status?: number; statusCode?: number }).status ?? (failure as { statusCode?: number }).statusCode;
      if (status && status >= 400 && status < 500) { localStorage.removeItem(key); setPending(undefined); changed(); }
      setError(status === 409 ? 'This request changed. Review its current question before answering.'
        : 'The response could not be confirmed. Retry to check the same command.');
    } finally { setBusy(false); }
  };
  if (request.runId || !request.question || ['admitted', 'resolved', 'cancelled'].includes(request.state)) return null;
  return <section id={`voice-question-${request.id}`} className="voice-clarification" aria-labelledby={titleId}>
        <strong id={titleId}>{request.displayName ?? request.summary}</strong>
        {error && <p role="alert">{error}</p>}
        {request.question && <Form onSubmit={event => { event.preventDefault(); void send('answer'); }}>
          <Form.Group controlId={`${titleId}-answer`}>
            <Form.Label>{questionInCaption ? 'Type an answer' : request.question.text}</Form.Label>
            <Form.Control as="textarea" maxLength={6000} value={pending?.kind === 'answer' ? pending.input.text : answer}
              onChange={event => setAnswer(event.target.value)} disabled={busy || !!pending || waiting} />
          </Form.Group>
          <Button className="mt-2" type="submit" disabled={busy || waiting || pending?.kind === 'cancel' || (!pending && !answer.trim())}>
            {busy ? 'Sending…' : waiting ? 'Answer received' : pending ? 'Retry answer' : 'Send answer'}
          </Button>
        </Form>}
        <Button className="mt-2" variant="outline-danger" disabled={busy || !!pending && pending.kind !== 'cancel'}
          onClick={() => void send('cancel')}>{pending?.kind === 'cancel' ? 'Retry cancellation' : 'Cancel request'}</Button>
        <Button className="mt-2 ms-2" variant="outline-secondary" onClick={changed}>Refresh</Button>
        {waiting && <p role="status">Answer received.</p>}
  </section>;
}

/** Also available from saved call history, without reconnecting audio or admitting old requests. */
export function VoicePendingRequests({ sessionId }: Readonly<{ sessionId: string }>) {
  const { realtimeService } = useServices(); const [requests, setRequests] = useState<VoicePendingRequest[]>([]);
  const [revision, setRevision] = useState(0); const [error, setError] = useState<string>();
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const state = await realtimeService.getVoiceSession(sessionId, abort.signal);
        if (!abort.signal.aborted) {
          setRequests(previous => mergeVoiceRequests(previous, state.pendingRequests ?? [])); setError(undefined);
          if (state.pendingRequests?.some(request => !['admitted', 'resolved', 'cancelled'].includes(request.state))) timer = setTimeout(() => void refresh(), 2000);
        }
      } catch { if (!abort.signal.aborted) setError('Pending requests could not be loaded.'); }
    };
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [sessionId, revision, realtimeService]);
  useEffect(() => { setRequests([]); }, [sessionId]);
  return <section aria-label="Pending voice requests">
    {error && <p role="alert">{error}</p>}
    {requests.map(request => <VoicePendingRequestCard key={request.id} sessionId={sessionId} request={request} changed={() => setRevision(value => value + 1)} />)}
  </section>;
}
