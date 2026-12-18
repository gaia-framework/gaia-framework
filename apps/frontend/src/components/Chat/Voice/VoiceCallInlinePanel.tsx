import type { RealtimeApprovalSession } from '../../../types';
import React, { useEffect, useId, useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import SettingsIcon from '@mui/icons-material/Settings';
import { useTheme } from '../../../hooks/useTheme';
import CloseIcon from '@mui/icons-material/Close';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import { CallDuration, MinimizeCall } from './FloatingVoiceCall';
import type { VoiceCallView } from './ConversationVoiceCall';
import { VoiceToolHandling } from './VoiceToolHandling';
import { VoiceModelPicker } from './VoiceModelPicker';
import './VoiceCallInlinePanel.css';

interface VoiceCallInlinePanelProps extends VoiceCallView {
  startedAt?: number;
  onApprovalSessionChange?: (session: RealtimeApprovalSession | null) => void;
}

const VoiceCallInlinePanel: React.FC<VoiceCallInlinePanelProps> = ({
  call, selection, retryModels, sessionInstructions, setSessionInstructions, onClose, onSwitch, onMinimize, onApprovalSessionChange, controls, startedAt,
}) => {
  const guidanceId = useId();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { theme } = useTheme();
  const { submitToolApprovalDecision } = call;
  const isLive = selection.model?.runtime === 'live';
  useEffect(() => {
    const session = !isLive && call.connectionStatus === 'Ready' && call.realtimeSessionId
      ? { id: call.realtimeSessionId, decide: submitToolApprovalDecision }
      : null;
    onApprovalSessionChange?.(session);

    return () => onApprovalSessionChange?.(null);
  }, [isLive, call.connectionStatus, call.realtimeSessionId, onApprovalSessionChange, submitToolApprovalDecision]);
  const idle = call.connectionStatus === 'Disconnected';

  return <section className="voice-call-inline-panel" data-setup={idle || undefined} data-bs-theme={theme} aria-label="Voice call">
    <div className="voice-call-inline-main">
      <div className="voice-call-inline-title-row">
        <HeadsetMicIcon fontSize="small" /><span className="voice-call-inline-title">Voice Call</span>
        {!idle && <span role="status" className={`voice-call-inline-status ${call.connectionStatus === 'Ready' ? 'ready' : 'configuring'}`}>
          {call.connectionStatus}
        </span>}
        <CallDuration startedAt={startedAt} />
        {isLive && !idle && <>
          {onMinimize && <MinimizeCall onClick={onMinimize} />}
          {onSwitch && <Button size="sm" variant="outline-secondary" aria-label="Expand call" title="Expand call" onClick={onSwitch}>
            <OpenInFullIcon fontSize="small" />
          </Button>}
          <Button size="sm" variant="outline-secondary" aria-label="Call settings" onClick={() => setSettingsOpen(true)}><SettingsIcon fontSize="small" /></Button>
          <Button className="voice-call-end" size="sm" variant="danger" onClick={call.disconnect}>End Call</Button>
        </>}
        {!onMinimize && <button type="button" className="voice-call-inline-close" onClick={onClose} aria-label="Close voice call">
          <CloseIcon fontSize="small" />
        </button>}
      </div>
      {(idle || !isLive) && <div className="voice-call-inline-controls voice-call-connect">
        <VoiceModelPicker selection={selection} onRetry={retryModels} disabled={!idle || call.preparing} labelled className="voice-call-selectors" />
        {idle
          ? <Button size="sm" variant="primary" onClick={call.connect} disabled={selection.loading || call.preparing || !selection.model || !selection.voice}>
            {call.preparing ? 'Creating conversation…' : 'Connect'}
          </Button>
          : <Button size="sm" variant="danger" onClick={call.disconnect}>End Call</Button>}
      </div>}
      {idle && isLive && <details className="voice-inline-guidance">
        <summary>Voice guidance <span>Optional</span></summary>
        <Form.Group className="mt-2" controlId={guidanceId}>
          <Form.Label visuallyHidden>Voice guidance</Form.Label>
          <Form.Control as="textarea" rows={2} value={sessionInstructions} maxLength={8_000}
            disabled={call.preparing} onChange={event => setSessionInstructions(event.target.value)}
            placeholder="Set the greeting or speaking style for this call." />
        </Form.Group>
      </details>}
      {idle && isLive && selection.model?.defaultDelegationMode && selection.model.capabilities?.delegationModes?.length !== 1 && <VoiceToolHandling value={call.delegationMode}
        inherited={selection.defaultDelegationMode} disabled={call.preparing} onChange={call.setDelegationMode} />}
      {call.connectError && !selection.error && <div className="voice-call-inline-error" role="alert">{call.connectError}</div>}
      {call.effectiveModel && call.effectiveModel !== selection.model?.providerModel &&
        <small className="voice-call-inline-model">Connected model: {call.effectiveModel}</small>}
      {controls}
      <Modal show={settingsOpen} onHide={() => setSettingsOpen(false)} centered
        dialogClassName={`custom-modal voice-call-settings ${theme}`} data-bs-theme={theme} aria-labelledby="voice-call-settings-title">
        <Modal.Header closeButton closeVariant={theme === 'dark' ? 'white' : undefined}>
          <Modal.Title id="voice-call-settings-title">Call settings</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <VoiceModelPicker selection={selection} disabled={!idle || call.preparing} />
          {sessionInstructions && <p className="voice-call-settings-guidance">Voice guidance · {sessionInstructions}</p>}
          {!idle && <p className="voice-call-settings-hint">End the call to change the model or voice.</p>}
        </Modal.Body>
      </Modal>
    </div>
  </section>;
};
export default VoiceCallInlinePanel;
