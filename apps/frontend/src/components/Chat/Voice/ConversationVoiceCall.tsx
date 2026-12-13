import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { RealtimeApprovalSession } from '../../../types';
import { useConversationVoiceCall } from '../../../hooks/useConversationVoiceCall';
import { useVoiceSelection } from '../../../hooks/voice/useVoiceSelection';
import VoiceCallModal from '../../Modals/VoiceCallModal';
import VoiceCallInlinePanel from './VoiceCallInlinePanel';
import { LiveVoiceControls } from './LiveVoiceControls';
import { FloatingVoiceCall } from './FloatingVoiceCall';
import type { CallDock } from './VoiceCallShell';

type Display = 'modal' | 'inline';

interface Props {
  display: Display;
  dock?: CallDock;
  show?: boolean;
  backendUrl: string;
  conversationId?: string | null;
  onClose: () => void;
  onRealtimeMessagePersisted?: (role: 'user' | 'assistant', sequence?: number | null) => void;
  onApprovalSessionChange?: (session: RealtimeApprovalSession | null) => void;
}

export interface VoiceCallView {
  call: ReturnType<typeof useConversationVoiceCall>;
  selection: ReturnType<typeof useVoiceSelection>;
  sessionInstructions: string;
  setSessionInstructions: (value: string) => void;
  onClose: () => void;
  onSwitch?: () => void;
  onMinimize?: () => void;
  controls: ReactNode;
}

// The shell owns one session. Changing where it appears must never restart
// capture, acquire a second socket, or create a second animation director.
export function ConversationVoiceCall({
  display, dock: placement, show = true, backendUrl, conversationId, onClose, onRealtimeMessagePersisted, onApprovalSessionChange,
}: Props) {
  const selection = useVoiceSelection();
  const [sessionInstructions, setSessionInstructions] = useState('');
  const [view, setView] = useState(display);
  const [startedAt, setStartedAt] = useState<number>();
  const call = useConversationVoiceCall({
    backendUrl, conversationId, assistantId: selection.assistantId, visible: show, pinned: placement?.pinned, sessionInstructions,
    initialPlatform: selection.model?.provider, sessionModel: selection.model,
    sessionVoice: selection.voice?.id, onRealtimeMessagePersisted,
  });
  const { refresh, model } = selection;
  const { setPlatform, connectionStatus } = call;
  const isLive = model?.runtime === 'live';
  const ready = connectionStatus === 'Ready';
  const idle = connectionStatus === 'Disconnected';

  const { pin, pinned, minimized } = placement ?? {};
  const { live } = call;
  useLayoutEffect(() => {
    if (pinned && idle) {
      if (minimized) onClose();
      else pin?.();
    } else if (!pinned && isLive && ready && conversationId && live.sessionId && live.conversationId === conversationId) {
      pin?.(conversationId);
    }
  }, [pin, pinned, minimized, idle, isLive, ready, conversationId, live.sessionId, live.conversationId, onClose]);

  useEffect(() => { setView(display); }, [display, show]);
  useEffect(() => { if (model) setPlatform(model.provider); }, [model, setPlatform]);
  useEffect(() => {
    if (show && idle) return refresh();
  }, [show, idle, refresh]);
  useEffect(() => {
    if (idle) setStartedAt(undefined);
    if (ready) setStartedAt(previous => previous ?? performance.now());
  }, [ready, idle]);

  // Keep React's portal target stable. Only its parent changes, so even an
  // OffscreenCanvas, an in-flight decision and a draft survive the move.
  const [host] = useState(() => document.createElement('div'));
  const dock = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(host);
  }, [host]);
  const hasControls = isLive && (view === 'inline' || !idle || live.entries.length > 0 || !!live.error || !!live.sessionId);
  const close = () => {
    call.disconnect();
    setSessionInstructions('');
    onClose();
  };
  const common: VoiceCallView = {
    call, selection, sessionInstructions, setSessionInstructions, onClose: close,
    controls: hasControls && <div className="voice-controls-slot" ref={dock} />,
    onMinimize: pinned ? placement?.minimize : undefined,
    onSwitch: isLive && ready ? () => setView(view === 'inline' ? 'modal' : 'inline') : undefined,
  };

  if (!show) return null;
  const inline = <VoiceCallInlinePanel {...common} startedAt={startedAt} onApprovalSessionChange={onApprovalSessionChange} />;
  let panel: ReactNode;
  if (placement?.minimized) {
    panel = <FloatingVoiceCall call={call} startedAt={startedAt} controls={common.controls}
      onRestore={placement.restore} onEnd={close} />;
  } else if (view === 'modal') {
    panel = <VoiceCallModal {...common} conversationId={conversationId} />;
  } else {
    panel = placement ? placement.slot && createPortal(inline, placement.slot) : inline;
  }

  return <>
    {panel}
    {hasControls && createPortal(
      <LiveVoiceControls compact showInput={model.capabilities.textContext !== false} live={live}
        onReturn={placement?.minimized ? () => { setView('inline'); placement.restore(); } : undefined}
        ready={ready} recordingAllowed={model.capabilities.fullCallRecording === true} />, host,
    )}
  </>;
}
