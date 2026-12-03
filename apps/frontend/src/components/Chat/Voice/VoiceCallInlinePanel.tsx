import type { RealtimeApprovalSession } from '../../../types';
import React, { useEffect, useRef, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import SettingsIcon from '@mui/icons-material/Settings';
import { useTheme } from '../../../hooks/useTheme';
import CloseIcon from '@mui/icons-material/Close';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import { useVoiceSelection } from '../../../hooks/voice/useVoiceSelection';
import { useConversationVoiceCall } from '../../../hooks/useConversationVoiceCall';
import { VoiceToolHandling } from './VoiceToolHandling';
import { VoiceModelPicker } from './VoiceModelPicker';
import { LiveVoiceControls } from './LiveVoiceControls';
import './VoiceCallInlinePanel.css';

interface VoiceCallInlinePanelProps {
  backendUrl: string;
  conversationId?: string | null;
  onClose: () => void;
  onRealtimeMessagePersisted?: (role: 'user' | 'assistant', sequence?: number | null) => void;
  onApprovalSessionChange?: (session: RealtimeApprovalSession | null) => void;
}

const VoiceCallInlinePanel: React.FC<VoiceCallInlinePanelProps> = ({
  backendUrl, conversationId, onClose, onRealtimeMessagePersisted, onApprovalSessionChange,
}) => {
  const selection = useVoiceSelection();
  const call = useConversationVoiceCall({
    backendUrl, conversationId, assistantId: selection.assistantId, onRealtimeMessagePersisted,
    initialPlatform: selection.model?.provider, sessionModel: selection.model, sessionVoice: selection.voice?.id
  });
  const [seconds, setSeconds] = useState(0);
  const connectedAt = useRef<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { theme } = useTheme();
  const { setPlatform, submitToolApprovalDecision } = call;
  const isLive = selection.model?.runtime === 'live';
  useEffect(() => {
    if (selection.model) setPlatform(selection.model.provider);
  }, [selection.model, setPlatform]);
  useEffect(() => {
    const session = !isLive && call.connectionStatus === 'Ready' && call.realtimeSessionId
      ? { id: call.realtimeSessionId, decide: submitToolApprovalDecision }
      : null;
    onApprovalSessionChange?.(session);

    return () => onApprovalSessionChange?.(null);
  }, [isLive, call.connectionStatus, call.realtimeSessionId, onApprovalSessionChange, submitToolApprovalDecision]);
  useEffect(() => {
    if (call.connectionStatus === 'Disconnected') {
      connectedAt.current = null;
      return;
    }

    if (call.connectionStatus === 'Ready') connectedAt.current ??= performance.now();
    const started = connectedAt.current;
    if (started === null) return;

    const tick = () => setSeconds(Math.floor((performance.now() - started) / 1000));
    tick();
    const timer = window.setInterval(tick, 1000);

    return () => clearInterval(timer);
  }, [call.connectionStatus]);
  const idle = call.connectionStatus === 'Disconnected';
  const { refresh } = selection;

  useEffect(() => {
    if (idle)
      return refresh();
  }, [idle, refresh]);

  return <section className="voice-call-inline-panel" aria-label="Voice call">
    <div className="voice-call-inline-main">
      <div className="voice-call-inline-title-row">
        <HeadsetMicIcon fontSize="small" /><span className="voice-call-inline-title">Voice Call</span>
        <span className={`voice-call-inline-status ${call.connectionStatus === 'Ready' ? 'ready' : idle ? 'disconnected' : 'configuring'}`}>
          {call.connectionStatus}
        </span>
        <span className="voice-call-inline-duration">{Math.floor(seconds / 60).toString().padStart(2, '0')}:{(seconds % 60).toString().padStart(2, '0')}</span>
        {isLive && !idle && <>
          <Button size="sm" variant="outline-secondary" aria-label="Call settings" onClick={() => setSettingsOpen(true)}><SettingsIcon fontSize="small" /></Button>
          <Button className="voice-call-end" size="sm" variant="danger" onClick={call.disconnect}>End Call</Button>
        </>}
      </div>
      {(idle || !isLive) && <div className="voice-call-inline-controls">
        <VoiceModelPicker selection={selection} disabled={!idle || call.preparing} />
        {idle
          ? <Button size="sm" variant="success" onClick={call.connect} disabled={selection.loading || call.preparing || !selection.model || !selection.voice}>
            {call.preparing ? 'Creating conversation…' : 'Connect'}
          </Button>
          : <Button size="sm" variant="danger" onClick={call.disconnect}>End Call</Button>}
      </div>}
      {idle && isLive && selection.model?.defaultDelegationMode && <VoiceToolHandling value={call.delegationMode}
        inherited={selection.defaultDelegationMode} disabled={call.preparing} onChange={call.setDelegationMode} />}
      {(selection.error || call.connectError) && <div className="voice-call-inline-error" role="alert">{selection.error || call.connectError}</div>}
      {call.effectiveModel && call.effectiveModel !== selection.model?.providerModel &&
        <small className="voice-call-inline-model">Connected model: {call.effectiveModel}</small>}
      {isLive && <LiveVoiceControls compact live={call.live} ready={call.connectionStatus === 'Ready'}
        recordingAllowed={selection.model?.capabilities.fullCallRecording === true} />}
      <Modal show={settingsOpen} onHide={() => setSettingsOpen(false)} centered
        dialogClassName={`custom-modal voice-call-settings ${theme}`} data-bs-theme={theme} aria-labelledby="voice-call-settings-title">
        <Modal.Header closeButton closeVariant={theme === 'dark' ? 'white' : undefined}>
          <Modal.Title id="voice-call-settings-title">Call settings</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <VoiceModelPicker selection={selection} disabled={!idle || call.preparing} labelled />
          {!idle && <p className="voice-call-settings-hint">End the call to change the model or voice.</p>}
        </Modal.Body>
      </Modal>
    </div>
    <button type="button" className="voice-call-inline-close" onClick={() => {
      call.disconnect();
      onClose();
    }} aria-label="Close voice call">
      <CloseIcon fontSize="small" />
    </button>
  </section>;
};
export default VoiceCallInlinePanel;
