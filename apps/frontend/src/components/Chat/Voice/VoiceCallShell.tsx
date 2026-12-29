import { createContext, useCallback, useContext, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { useMatch, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import type { RealtimeApprovalSession } from '../../../types';
import { useConversation } from '../../../hooks/useConversation';
import { useSettings } from '../../../hooks/useSettings';
import type { VoiceEndNotice } from '../../../hooks/voice/useLiveVoiceProtocol';
import { getWebSocketUrl } from '../../../utils/websocketUtils';
import { ConversationVoiceCall } from './ConversationVoiceCall';

interface ChatDock {
  requestCall: () => void;
  setSlot: (node: HTMLDivElement | null) => void;
  setCaptionSlot: (node: HTMLDivElement | null) => void;
  showing: boolean;
  active: boolean;
  idleHeader: boolean;
  approvalSession: RealtimeApprovalSession | null;
}

const Dock = createContext<ChatDock | null>(null);

export const useVoiceCallDock = () => useContext(Dock);

export interface CallDock {
  slot: HTMLDivElement | null;
  captionSlot?: HTMLDivElement | null;
  pinned: boolean;
  minimized: boolean;
  pin: (conversationId?: string) => void;
  setIdleHeader: (idle: boolean) => void;
  notifyEnd: (reason: VoiceEndNotice) => void;
  minimize: () => void;
  restore: () => void;
}

function MountedCall({ dock, conversationId, close, onApproval }: Readonly<{
  dock: CallDock;
  conversationId?: string;
  close: () => void;
  onApproval: (value: RealtimeApprovalSession | null) => void;
}>) {
  const { settings } = useSettings();
  const { markConversationActivity } = useConversation();
  const persisted = useCallback((role: 'user' | 'assistant', sequence?: number | null) => {
    if (conversationId) markConversationActivity(conversationId, role === 'user' ? 'user_message' : 'assistant_message',
      undefined, sequence);
  }, [conversationId, markConversationActivity]);

  return <ConversationVoiceCall display={settings.realtimeCallDisplayMode} dock={dock}
    backendUrl={getWebSocketUrl()} conversationId={conversationId} onClose={close}
    onRealtimeMessagePersisted={persisted} onApprovalSessionChange={onApproval} />;
}

// Inside the authenticated, account-keyed app shell, outside the routed pages.
// Only an admitted Live session can pin a conversation. Never persist a call
// or try to join one on a reload, login or route change.
export function VoiceCallShell({ children }: Readonly<{ children: ReactNode }>) {
  const navigate = useNavigate();
  const routeId = useMatch('/conversations/:conversationId')?.params.conversationId;
  const inChat = !!useMatch('/') || !!routeId;
  const [call, setCall] = useState<{ owner?: string; minimized?: boolean; completedIn?: string }>();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [captionSlot, setCaptionSlot] = useState<HTMLDivElement | null>(null);
  const [idleHeader, setIdleHeader] = useState(false);
  const noticeId = useId();
  const [approvalSession, setApprovalSession] = useState<RealtimeApprovalSession | null>(null);
  const owner = call?.owner;
  const away = !!owner && owner !== routeId;
  const minimized = !!owner && (away || !!call?.minimized);
  // On hangup the current page may still show its captions and replay controls.
  // Never carry that finished session into another conversation.
  const present = !!call && (inChat || !!owner) && (!call.completedIn || call.completedIn === routeId);
  const close = useCallback(() => {
    setCall(undefined);
    setIdleHeader(false);
    setApprovalSession(null);
  }, []);
  useLayoutEffect(() => () => { toast.dismiss(noticeId); }, [noticeId]);
  const notifyEnd = useCallback((reason: VoiceEndNotice) => {
    if (!owner) return;
    // A minimized call may be over a different chat. Never include the
    // provider error, captions or conversation title in the notification.
    const expired = reason === 'duration_limit';
    const notify = expired ? toast.info : toast.error;
    notify(<div>
      {expired ? 'Voice call reached its time limit.' : 'Voice call ended unexpectedly.'}{' '}
      <button type="button" className="btn btn-link p-0" onClick={() => {
        toast.dismiss(noticeId);
        navigate('/conversations/' + encodeURIComponent(owner));
      }}>Open chat</button>
    </div>, { toastId: noticeId });
  }, [noticeId, owner, navigate]);
  const pin = useCallback((id?: string) => {
    setCall(previous => {
      if (!previous || previous.owner === id) return previous;
      return id ? { owner: id } : { completedIn: previous.owner };
    });
  }, []);
  useLayoutEffect(() => {
    if (call && !present) close();
  }, [present, call, close]);

  const restore = () => {
    // A second chat's headset button always leads back to the current call.
    // Route matching, not the sidebar's possibly stale selection, controls
    // when the source conversation's panel may be shown.
    if (away) navigate('/conversations/' + encodeURIComponent(owner));
    setCall(previous => ({ ...previous, minimized: false }));
  };
  const dock = {
    slot, captionSlot, minimized, pinned: !!owner, pin, restore, setIdleHeader, notifyEnd,
    minimize: () => setCall({ owner, minimized: true }),
  };

  return <Dock.Provider value={{
    requestCall: restore, setSlot, setCaptionSlot, showing: present && !minimized, active: !!owner, idleHeader,
    approvalSession: minimized ? null : approvalSession,
  }}>
    {present && <MountedCall conversationId={owner ?? routeId} dock={dock}
      close={close} onApproval={setApprovalSession} />}
    {children}
  </Dock.Provider>;
}
