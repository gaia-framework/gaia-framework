import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import type { VoiceModel } from '@gaia-framework/browser-sdk';
import { createPortal } from 'react-dom';
import type { RealtimeApprovalSession } from '../../../types';
import { useConversationVoiceCall } from '../../../hooks/useConversationVoiceCall';
import { useVoiceSelection } from '../../../hooks/voice/useVoiceSelection';
import VoiceCallModal from '../../Modals/VoiceCallModal';
import VoiceCallInlinePanel from './VoiceCallInlinePanel';
import { LiveVoiceControls } from './LiveVoiceControls';
import { VoiceCaptionPreview } from './VoiceCaptionPreview';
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
  retryModels: () => void;
  onMinimize?: () => void;
  controls: ReactNode;
}

interface SessionScope {
  conversationId?: string | null;
  createdId?: string;
  generation: number;
}

export function ConversationVoiceCall(props: Readonly<Props>) {
  const selection = useVoiceSelection();
  const { conversationId } = props;
  const [scope, setScope] = useState<SessionScope>({ conversationId, generation: 0 });
  // Bind the hooks and their late callbacks to one chat before rendering them.
  // Only Connect's own new-chat activation can carry setup into another route.
  if (conversationId !== scope.conversationId) {
    const activating = conversationId && conversationId === scope.createdId;
    setScope({ conversationId, generation: activating ? scope.generation : scope.generation + 1 });
  }
  return <VoiceSession key={scope.generation} {...props} selection={selection}
    onConversationCreated={createdId => setScope(previous => ({ ...previous, createdId }))} />;
}

// The shell owns one session. Changing where it appears must never restart
// capture, acquire a second socket, or create a second animation director.
function VoiceSession({
  display, dock: placement, show = true, backendUrl, conversationId, onClose, onRealtimeMessagePersisted, onApprovalSessionChange,
  selection, onConversationCreated,
}: Props & { selection: VoiceCallView['selection']; onConversationCreated: (id: string) => void }) {
  const [drafts, setDrafts] = useState<Partial<Record<VoiceModel['runtime'], string>>>({});
  const clearDrafts = useCallback(() => setDrafts({}), []);
  const [view, setView] = useState(display);
  const runtime = selection.model?.runtime;
  const sessionInstructions = runtime && (runtime === 'live' || view === 'modal') ? drafts[runtime] ?? '' : '';
  const setSessionInstructions = (value: string) => {
    if (runtime) setDrafts(previous => ({ ...previous, [runtime]: value }));
  };
  const [startedAt, setStartedAt] = useState<number>();
  const call = useConversationVoiceCall({
    backendUrl, conversationId, assistantId: selection.assistantId, visible: show, pinned: placement?.pinned, sessionInstructions,
    initialPlatform: selection.model?.provider, sessionModel: selection.model,
    sessionVoice: selection.voice?.id, onRealtimeMessagePersisted, onConversationCreated, onNewChat: clearDrafts,
  });
  const { refresh, model } = selection;
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const { setPlatform, connectionStatus } = call;
  const isLive = model?.runtime === 'live';
  const ready = connectionStatus === 'Ready';
  const idle = connectionStatus === 'Disconnected';

  const { pin, pinned, minimized, setIdleHeader, notifyEnd } = placement ?? {};
  const { live } = call;
  useLayoutEffect(() => {
    setIdleHeader?.(view === 'inline' && idle && !call.preparing);
  }, [setIdleHeader, view, idle, call.preparing]);
  useLayoutEffect(() => {
    if (pinned && idle) {
      if (minimized) {
        if (live.endNotice) notifyEnd?.(live.endNotice);
        onClose();
      }
      else pin?.();
    } else if (!pinned && isLive && ready && conversationId && live.sessionId && live.conversationId === conversationId) {
      pin?.(conversationId);
    }
  }, [pin, pinned, minimized, idle, isLive, ready, conversationId, live.sessionId, live.conversationId,
    live.endNotice, notifyEnd, onClose]);

  useEffect(() => { setView(display); }, [display, show]);
  useEffect(() => { if (model) setPlatform(model.provider); }, [model, setPlatform]);
  useEffect(() => {
    if (show && idle) return refresh();
  }, [show, idle, refresh, catalogAttempt]);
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
  const hasActivity = live.taskIds?.length || live.pendingRequests?.length;
  const hasControls = isLive && (!idle || !!live.sessionId || !!live.error || live.entries.length > 0
    || (view === 'inline' && !!hasActivity));
  const close = () => {
    call.disconnect();
    clearDrafts();
    onClose();
  };
  const common: VoiceCallView = {
    call, selection, sessionInstructions, setSessionInstructions, onClose: close,
    retryModels: () => setCatalogAttempt(previous => previous + 1),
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
    {isLive && ready && view === 'inline' && placement?.captionSlot && !placement.minimized
      && live.conversationId === conversationId && live.previews &&
      createPortal(<VoiceCaptionPreview previews={live.previews} />, placement.captionSlot)}
    {hasControls && createPortal(
      <LiveVoiceControls compact showInput={model.capabilities.textContext !== false} live={live} onEnd={call.disconnect}
        onReturn={placement?.minimized ? () => { setView('inline'); placement.restore(); } : undefined}
        ready={ready} recordingAllowed={model.capabilities.fullCallRecording === true} />, host,
    )}
  </>;
}
