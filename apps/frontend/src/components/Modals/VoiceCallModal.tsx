import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Modal, Button, Form } from 'react-bootstrap';
import { useTheme } from '../../hooks/useTheme';
import { useConversationVoiceCall } from '../../hooks/useConversationVoiceCall';
import { useVoiceSelection } from '../../hooks/voice/useVoiceSelection';
import { VoiceToolHandling } from '../Chat/Voice/VoiceToolHandling';
import RealtimeVoiceApprovals from '../Chat/Voice/RealtimeVoiceApprovals';
import { VoiceModelPicker } from '../Chat/Voice/VoiceModelPicker';
import { LiveVoiceControls } from '../Chat/Voice/LiveVoiceControls';
import Message from '../Chat/Messages/Message';
import './VoiceCallModal.css';

interface VoiceCallModalProps {
  show: boolean; onHide: () => void; backendUrl: string; conversationId?: string | null;
  onRealtimeMessagePersisted?: (role: 'user' | 'assistant', sequence?: number | null) => void;
}

const VoiceCallModal: React.FC<VoiceCallModalProps> = ({ show, onHide, backendUrl, conversationId, onRealtimeMessagePersisted }) => {
  const { theme } = useTheme();
  const selection = useVoiceSelection();
  const [textInput, setTextInput] = useState('');
  const [textError, setTextError] = useState<string>();
  const [sessionInstructions, setSessionInstructions] = useState('');
  const guidanceId = useId();
  const titleId = useId();
  const captions = useRef<HTMLElement>(null);
  const followCaptions = useRef(true);
  const call = useConversationVoiceCall({
    backendUrl, conversationId, assistantId: selection.assistantId, visible: show, sessionInstructions,
    initialPlatform: selection.model?.provider, sessionModel: selection.model,
    sessionVoice: selection.voice?.id, onRealtimeMessagePersisted
  });
  const { setPlatform } = call;
  const isLive = selection.model?.runtime === 'live';
  const supportsText = selection.model?.capabilities?.textContext !== false;
  const idle = call.connectionStatus === 'Disconnected';
  const { refresh } = selection;
  const showLivePanel = isLive && (!idle || call.live.entries.length > 0 || !!call.live.error || !!call.live.sessionId);

  useLayoutEffect(() => {
    if (followCaptions.current && captions.current) captions.current.scrollTop = captions.current.scrollHeight;
  }, [call.live.entries]);

  useEffect(() => {
    if (show && idle)
      return refresh();
  }, [show, idle, refresh]);

  const statusClass = call.connectionStatus === 'Ready' ? 'ready' : idle ? 'disconnected' : 'configuring';
  useEffect(() => { if (selection.model) setPlatform(selection.model.provider); }, [selection.model, setPlatform]);
  const close = () => {
    call.disconnect();
    setTextInput('');
    setSessionInstructions('');
    followCaptions.current = true;
    onHide();
  };
  const send = async () => {
    if (call.connectionStatus !== 'Ready' || !textInput.trim() || call.live.pendingText) return;

    const submitted = textInput;

    try {
      await call.sendTextMessage(submitted);

      setTextInput(current => current === submitted ? '' : current);
      setTextError(undefined);
    } catch { setTextError('Delivery was not confirmed. Check the conversation before sending again.'); }
  };

  return <Modal show={show} onHide={close} centered size="lg"
    dialogClassName={`custom-modal voice-call-modal ${theme}`} backdropClassName="custom-backdrop"
    data-bs-theme={theme} aria-labelledby={titleId}>
    <Modal.Header closeButton closeVariant={theme === 'dark' ? 'white' : undefined}>
      <div className="voice-call-header-copy">
        <Modal.Title id={titleId}>Voice Call</Modal.Title>
        <output className={`voice-call-status-pill ${statusClass}`}>{call.connectionStatus}</output>
      </div>
    </Modal.Header>
    <Modal.Body className="voice-call-body">
      {(selection.error || call.connectError) && <div className="voice-call-alert" role="alert">{selection.error || call.connectError}</div>}
      {idle ? <section className="voice-call-setup">
        <VoiceModelPicker selection={selection} disabled={call.preparing} labelled className="voice-call-picker" />
        <Form.Group controlId={guidanceId}>
          <Form.Label>{isLive ? 'Voice guidance' : 'Call Instructions'} <span className="voice-call-optional">Optional</span></Form.Label>
          <Form.Control as="textarea" rows={2} value={sessionInstructions}
            onChange={event => setSessionInstructions(event.target.value)}
            maxLength={isLive ? 8_000 : undefined} disabled={call.preparing}
            placeholder={isLive ? 'Set the greeting or speaking style for this call.' : 'Leave blank to use your existing settings.'} />
        </Form.Group>
        {isLive && selection.model?.defaultDelegationMode && <VoiceToolHandling value={call.delegationMode}
          inherited={selection.defaultDelegationMode} disabled={call.preparing} onChange={call.setDelegationMode} />}
      </section> : <details className="voice-call-current-settings">
        <summary>Call settings <span>{selection.model?.displayName} · {selection.voice?.displayName}</span></summary>
        <dl>
          <dt>Model</dt><dd>{call.effectiveModel ?? selection.model?.providerModel}</dd>
          <dt>{isLive ? 'Voice guidance' : 'Call instructions'}</dt><dd>{sessionInstructions || 'Default'}</dd>
        </dl>
      </details>}
      {!isLive && call.connectionStatus === 'Ready' && conversationId && call.realtimeSessionId &&
        <RealtimeVoiceApprovals conversationId={conversationId} sessionId={call.realtimeSessionId}
          onDecision={call.submitToolApprovalDecision} />}
      {!isLive && <section className="voice-call-section"><Form.Label>Send Text Message</Form.Label>
        <div className="voice-call-text-row">
          <Form.Control value={textInput} onChange={event => setTextInput(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') void send(); }} placeholder="Type a message" aria-label="Message or correction" />
          <Button onClick={() => void send()} disabled={call.connectionStatus !== 'Ready' || !textInput.trim() || call.live.pendingText}>Send</Button>
        </div>
        {textError && <div className="voice-call-alert" role="alert">{textError}</div>}
      </section>}
      {showLivePanel && <section className="voice-call-section voice-call-live">
        {call.live.restoredContext && <div className="voice-call-status-note" role="status">Reconnected with context restored from GAIA. Full-call recording starts off.</div>}
        {Array.from(call.live.receipts ?? [], ([id, receipt]) =>
          <output key={id} data-resource={id} data-revision={receipt.revision}>{receipt.confirmation}</output>)}
        <LiveVoiceControls compact showInput={supportsText} live={call.live} ready={call.connectionStatus === 'Ready'}
          recordingAllowed={selection.model?.capabilities.fullCallRecording === true} />
        {supportsText && <><h3>Live captions</h3>
        <section className="messages-box" aria-label="Live captions" ref={captions}
          onScroll={({ currentTarget: box }) => {
            followCaptions.current = box.scrollHeight - box.clientHeight - box.scrollTop < 32;
          }}>
          {call.live.entries.map(entry => <div key={entry.id} className="voice-modal-caption">
            <Message message={{
              id: entry.messageId, role: entry.speaker,
              voice: { sessionId: entry.sessionId, kind: 'spoken' },
              realtime: { source: { sessionId: entry.sessionId, entryId: entry.id } },
              content: [{ type: 'text', text: entry.text }]
            }} />
          </div>)}
        </section></>}
      </section>}
      {!isLive && <div className="voice-call-panels">
        <section className="voice-call-panel"><h4>Messages</h4><div className="messages-box">
          {call.messages.map((message, index) => <div className="message-line" key={index}>{message}</div>)}
        </div></section>
        <section className="voice-call-panel"><h4>Audio Messages</h4><div className="messages-box">
          {call.audioMessages.map((message, index) => <div className="message-line" key={index}>{message}</div>)}
        </div></section>
      </div>}
    </Modal.Body>
    <Modal.Footer>
      {idle ? <Button variant="success" onClick={call.connect} disabled={selection.loading || call.preparing || !selection.model || !selection.voice}>
        {call.preparing ? 'Creating conversation…' : 'Connect'}</Button>
        : <Button variant="danger" onClick={call.disconnect}>End Call</Button>}
    </Modal.Footer>
  </Modal>;
};
export default VoiceCallModal;
