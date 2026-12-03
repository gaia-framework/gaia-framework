import { useCallback, useEffect, useId, useRef, useState } from 'react';
import ViewSidebarOutlined from '@mui/icons-material/ViewSidebarOutlined';
import { ApiClientError, type RunDto } from '@gaia-framework/browser-sdk';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { createPortal } from 'react-dom';
import { ChatDesktopPanel } from './ChatDesktopPanel';
import { assertDesktopAuthority } from '../../hooks/computers/useWorkspaceDesktop';
import { startedWorkspaceId } from '../../utils/toolPresentation';
import type { ChatMessage } from '../../types';
import './ChatWorkspaceDesktop.css';

interface DesktopCandidate { workspaceId: string; parentRunId: string }
interface ChatWorkspaceDesktopProps { conversationId: string; messages: ChatMessage[]; runs: RunDto[]; mount?: HTMLElement | null }

/** Message output supplies candidate IDs only; current human-session API reads grant access. */
function desktopCandidates({ conversationId, messages, runs }: ChatWorkspaceDesktopProps): DesktopCandidate[] {
  const activeParents = new Set(runs.filter(run => run.conversationId === conversationId && run.status === 'running').map(run => run.id));
  const candidates = new Map<string, DesktopCandidate>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.runId || !activeParents.has(message.runId)) continue;
    for (const item of message.content) {
      const workspaceId = startedWorkspaceId(item);
      if (workspaceId) candidates.set(`${message.runId}:${workspaceId}`, { workspaceId, parentRunId: message.runId });
    }
  }
  return [...candidates.values()];
}

export function ChatWorkspaceDesktop(props: Readonly<ChatWorkspaceDesktopProps>) {
  const candidates = desktopCandidates(props);
  const [selected, setSelected] = useState<string>();
  return <fieldset className="chat-workspace-actions" aria-label="Live Computer workspaces">
    {candidates.map((candidate, index) => <DesktopAction key={`${props.conversationId}:${candidate.parentRunId}:${candidate.workspaceId}`}
      {...candidate} selected={selected === candidate.workspaceId} onSelect={setSelected} mount={props.mount} number={candidates.length > 1 ? index + 1 : undefined} />)}
  </fieldset>;
}

function DesktopAction({ workspaceId, parentRunId, number, selected, onSelect, mount }: DesktopCandidate & {
  number?: number; selected: boolean; onSelect: (id: string) => void; mount?: HTMLElement | null;
}) {
  const launcher = useRef<HTMLButtonElement>(null);
  const { computersService } = useServices();
  const { currentUser, isLoggedIn } = useAuth();
  const client = computersService.gui;
  const userId = isLoggedIn ? currentUser?.id : undefined;
  const scope = `${userId ?? ''}:${parentRunId}:${workspaceId}`;
  const dialogId = useId();
  const [viewId] = useState(() => crypto.randomUUID());
  const [state, setState] = useState({ scope: '', generation: 0, available: false, open: false, busy: false });
  const request = useRef<AbortController | undefined>(undefined);
  const sequence = useRef(0);
  const openInChat = useRef(false);
  useEffect(() => { openInChat.current = selected && state.open && state.scope === scope; }, [selected, state.open, state.scope, scope]);
  const authorize = useCallback(async (signal: AbortSignal): Promise<number | undefined> => {
    if (!userId || !parentRunId) return;
    const workspace = await client.workspace(workspaceId, { signal });
    signal.throwIfAborted();
    if (workspace.id !== workspaceId || workspace.parentRunId !== parentRunId || workspace.status !== 'running'
      || workspace.gui !== true || !workspace.durable || !Number.isSafeInteger(workspace.generation) || workspace.generation! < 1) return;
    const view = { viewId, parentRunId, generation: workspace.generation! };
    const authority = await client.inspect(workspaceId, view, { signal });
    signal.throwIfAborted();
    assertDesktopAuthority(authority, workspaceId, view);
    return workspace.generation!;
  }, [client, workspaceId, parentRunId, userId, viewId]);

  useEffect(() => {
    const original = ++sequence.current;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    setState({ scope, generation: 0, available: false, open: false, busy: false });
    const refresh = async () => {
      if (disposed || document.hidden || request.current) return;
      const abort = new AbortController();
      request.current = abort;
      try {
        const generation = await authorize(abort.signal);
        clearTimeout(retryTimer);
        failures = 0;
        if (sequence.current === original && !abort.signal.aborted) setState(previous => ({
          scope, generation: generation ?? 0, available: generation !== undefined, busy: false,
          open: previous.scope === scope && previous.open && previous.generation === generation,
        }));
      } catch (error) {
        if (sequence.current !== original || abort.signal.aborted) return;
        const interrupted = error instanceof TypeError || (error instanceof ApiClientError &&
          (error.status === undefined || error.status === 0 || error.status >= 500));
        if (interrupted && openInChat.current && navigator.onLine && failures < 4) {
          // The five-second discovery poll serves closed launchers. An open desktop can
          // check its original binding sooner when a rotating runner regains its route.
          clearTimeout(retryTimer);
          retryTimer = setTimeout(() => void refresh(), 150 * 2 ** failures);
          failures++;
        }
        // Suspend viewing and input immediately, but preserve this view's receipt and control identity
        // across a transport interruption. Only a successful check of the same generation can restore it.
        setState(previous => interrupted && previous.scope === scope && previous.open
          ? { ...previous, available: false, busy: false }
          : { scope, generation: 0, available: false, open: false, busy: false });
      } finally {
        if (request.current === abort) request.current = undefined;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    const onVisible = () => { void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      disposed = true;
      sequence.current = original + 1;
      clearInterval(timer);
      clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      request.current?.abort();
      request.current = undefined;
    };
  }, [authorize, scope]);

  const open = async () => {
    if (state.scope !== scope || !state.available || state.busy) return;
    const original = sequence.current, abort = new AbortController();
    request.current?.abort();
    request.current = abort;
    setState(previous => ({ ...previous, busy: true }));
    try {
      // Revalidate immediately before opening; every desktop read also checks the original Run.
      const generation = await authorize(abort.signal);
      if (sequence.current === original && !abort.signal.aborted) {
        if (generation !== undefined) onSelect(workspaceId);
        setState({
          scope, generation: generation ?? 0, available: generation !== undefined, open: generation !== undefined, busy: false,
        });
      }
    } catch {
      if (sequence.current === original && !abort.signal.aborted) setState({ scope, generation: 0, available: false, open: false, busy: false });
    } finally {
      if (request.current === abort) request.current = undefined;
    }
  };
  const close = () => {
    setState(previous => ({ ...previous, open: false }));
    launcher.current?.focus({ preventScroll: true });
  };
  const visible = state.open && selected;
  const action = `${visible ? 'Hide' : 'Open'} Computer desktop${number ? ` ${number}` : ''}`;
  const panel = visible && <ChatDesktopPanel key={`${scope}:${state.generation}`} id={dialogId}
    workspaceId={workspaceId} expectedParentRunId={parentRunId} expectedGeneration={state.generation} client={client} suspended={!state.available} onClose={close} />;

  if (!userId || state.scope !== scope || (!state.available && !visible)) return null;
  return <>
    <button className="icon-button chat-desktop-launch" type="button" ref={launcher} disabled={state.busy}
      aria-expanded={visible} aria-controls={visible ? dialogId : undefined}
      aria-label={action} title={action} onClick={() => visible ? close() : void open()}>
      <ViewSidebarOutlined fontSize="small" aria-hidden="true" /><span>Desktop{number && ` ${number}`}</span>
      <span className="chat-desktop-live" aria-hidden="true" />
    </button>
    {mount ? createPortal(panel, mount) : panel}
  </>;
}
