import { useSpeech } from './speech/useSpeech';
import { initialSelection, rememberSelection, repositorySelection, selectionId } from './state/selection';
import { SpeechContext } from './speech/AnswerActions';
import { defaultModel } from './speech/settings/Preferences';
import { ConversationTurns } from './components/conversation/ConversationTurns';
import { appendTurn, promptLimit, type InsertTurn } from './components/conversation/turnDraft';
import { SessionAccess, type AccessChoice } from './components/repository/SessionAccess';
import { TabDraft } from './components/editor/TabDraft';
import { RebaseDialog } from './components/review/RebaseDialog';
import { verification } from './components/review/verification';
import { MergeDialog } from './components/review/MergeDialog';
import { Extensions } from './components/tools/Extensions';
import {
  type InterruptedDraft,
  type SteeringRequest,
  type TaskRequest,
  hasSteeringReceipt,
  prepareSteering,
  prepareTask,
  submitTask,
} from './state/drafts';
import { useFilePage } from './components/files/useFilePage';
import {
  Routines,
  Checks,
  TaskRequests,
  ModelPicker,
  ContextMeter,
  useCodeReasoning,
  useTurnPages,
  reasoningLabel,
  scrollRegion,
  useScrollRegion,
} from '@gaia-framework/code-preview-client/react';
import {
  worktreeIssue,
  LocalStatus,
  useInspection,
  useWorktreeState,
  WorkingFolder,
} from './components/repository/LocalCheckout';
import { Access } from './pages/Access';
import { ReviewDecision } from './components/review/ReviewDecision';
import { FileBrowser, NewFile } from './components/files/FileBrowser';
import { useBuffers } from './components/editor/Buffers';
import { FileDocument } from './preview/FileDocument';
import { Divider } from './components/layout/Divider';
import { Shell } from './Shell';
import { SharedBrowser } from './browser/shared/SharedBrowser';
import { LiveBrowser } from './browser/LiveBrowser';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DraftFiles, FilePicker } from './attachments/Attachments';
import { useAttachments } from './attachments/useAttachments';
import { AgentPanel, DelegationPicker } from './agents/Agents';
import type { CodeActivity, DelegationMode } from '@gaia-framework/code-preview-client';
import {
  parseDiff,
  CodeClient,
  type CodeCapabilities,
  type CodeSession,
  type CodeSummary,
} from '@gaia-framework/code-preview-client';
import {
  FiArrowUp,
  FiCornerDownLeft,
  FiSquare,
  FiCheckCircle,
  FiClock,
  FiGitBranch,
  FiColumns,
  FiFileText,
  FiGitMerge,
  FiHelpCircle,
  FiXCircle,
  FiAlertCircle,
  FiLogOut,
  FiMoon,
  FiPlay,
  FiPlus,
  FiRefreshCw,
  FiSearch,
  FiSidebar,
  FiSun,
  FiTerminal,
  FiGlobe,
  FiChevronRight,
} from 'react-icons/fi';
import './styles/style.css';
import './styles/workspace.css';
import './styles/review.css';
import './styles/conversation.css';
import { Stats, Changes } from './components/review/Changes';
import { Navigation } from './components/navigation/Navigation';
import { useTaskList } from './components/navigation/useTaskList';
import { CheckReports, Tabs, SideChat, type Pane } from './components/layout/Panels';

const LinkedTasks = lazy(() => import('./components/linked/LinkedTasks'));
const mark = new URL('./gaia.svg', import.meta.url).href;
const waiting = (s?: CodeSummary) => s && ['running', 'queued', 'stopping'].includes(s.state);
const requestId = () => crypto.randomUUID();
const guidanceWarning = 'Guidance unconfirmed. Check the conversation before retrying.';

function Studio({
  expiryWarning,
  running,
  drafts,
  api,
  logout,
  light,
  toggle,
}: {
  expiryWarning?: number;
  running: (value: boolean) => void;
  drafts: InterruptedDraft;
  api: CodeClient;
  logout: () => void;
  light: boolean;
  toggle: () => void;
}) {
  const [merging, merge] = useState(false);
  const [linked, showLinked] = useState(false);
  const [routines, showRoutines] = useState(false);
  const [caps, setCaps] = useState<CodeCapabilities | null>();
  const [id, select] = useState(initialSelection);
  const [model, selectModel] = useState('');
  const [target = '', choose] = useState<string>(),
    [session, setSession] = useState<CodeSession>(),
    [search, filter] = useState('');
  const [side, nav] = useState(innerWidth >= 1150),
    [overlay, setOverlay] = useState(innerWidth < 1150),
    [stacked, setStacked] = useState(innerWidth < 880),
    [pane, show] = useState<Pane | undefined>(innerWidth >= 1000 ? 'Changes' : undefined);
  const [openTools, setOpenTools] = useState<Pane[]>(['Changes']);
  const [inspected, setInspected] = useState<{ id: string; activity: CodeActivity }>();
  const inspectAgents = useCallback((activity: CodeActivity) => {
    setInspected({ id, activity });
    show('Agents');
    if (innerWidth < 1150) nav(false);
  }, [id]);
  const lastPane = useRef<Pane>('Changes');
  const tabSession = useRef(id);
  useEffect(() => {
    if (tabSession.current !== id) {
      tabSession.current = id;
      lastPane.current = pane ?? 'Changes';
      setOpenTools(pane && pane !== 'Changes' ? ['Changes', pane] : ['Changes']);
      return;
    }
    if (!pane) return;
    lastPane.current = pane;
    setOpenTools((previous) => (previous.includes(pane) ? previous : [...previous, pane]));
  }, [id, pane]);
  const navButton = useRef<HTMLButtonElement>(null);
  const hideButton = useRef<HTMLButtonElement>(null);
  const drawerOpen = side && overlay;
  useEffect(() => {
    const desktop = matchMedia('(min-width:1150px)');
    const split = matchMedia('(min-width:880px)');
    function adjustNavigation() {
      setOverlay(!desktop.matches);
      nav(desktop.matches);
    }
    const adjustWorkspace = () => setStacked(!split.matches);
    desktop.addEventListener('change', adjustNavigation);
    split.addEventListener('change', adjustWorkspace);
    return () => {
      desktop.removeEventListener('change', adjustNavigation);
      split.removeEventListener('change', adjustWorkspace);
    };
  }, []);
  useEffect(() => {
    if (!drawerOpen) return;
    const trigger = navButton.current;
    hideButton.current?.focus();
    return () => trigger?.focus();
  }, [drawerOpen]);
  const [actionBusy, working] = useState(false),
    [error, warn] = useState(''),
    [reload, refresh] = useState(0);
  const [sendingGuidance, setSendingGuidance] = useState(false);
  const busy = actionBusy || sendingGuidance;
  const [prompt, type] = useState(''),
    [command, cmd] = useState(''),
    [output, result] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const taskRequest = useRef<TaskRequest | undefined>(undefined);
  const modelFiles = useBuffers();
  const [launchPage, setLaunchPage] = useState<string>();
  const [standalone, setStandalone] = useState(false);
  const [browserLease, setBrowserLease] = useState<string>();
  const [fragment, setFragment] = useState<{ path: string; value?: string }>();
  const { draft, edit, text, dirty, restore, buffers } = modelFiles;

  const [action, confirm] = useState(''),
    [body, note] = useState('');
  const [full, focus] = useState(false);
  useEffect(() => {
    const w = Number(localStorage.getItem('code-width'));
    if (w >= 32 && w <= 68) document.documentElement.style.setProperty('--code-width', w + 'vw');
  }, []);
  const [locationHint, anchor] = useState<{ path: string; line?: number }>();
  const decision = useRef<number | undefined>(undefined);

  const selected = session?.id === id ? session : undefined;
  const { rows, navigation, stale } = useTaskList(
    api,
    caps ? (caps.draftScope ?? '') : undefined,
    reload,
    id,
    selected,
  );
  const conversation = useRef<HTMLElement>(null);
  const workspaceOnly = !!pane && !!selected && (stacked || full);
  const conversationCovered = drawerOpen || workspaceOnly;

  // A native popover lives above the rest of the app. Dismiss it when a
  // breakpoint change moves the conversation behind the workspace.
  useLayoutEffect(() => {
    if (!conversationCovered) return;
    conversation.current?.querySelectorAll<HTMLElement>('[popover]').forEach((popup) => {
      if (typeof popup.hidePopover === 'function' && popup.matches(':popover-open')) popup.hidePopover();
    });
  }, [conversationCovered]);

  const [choice, chooseTurn] = useState<{ id: string; model: string }>();
  const override =
    selected && caps?.turnModels && choice?.id === id && caps.models?.includes(choice.model)
      ? choice.model
      : undefined;
  const currentModel = selected ? (override ?? selected.model) : model;
  const media = useAttachments(api, caps, currentModel);
  const [delegation, delegate] = useState<DelegationMode>();
  const [workspace, setWorkspace] = useState<'shared' | 'isolated' | 'advice'>();
  const resetMedia = media.reset;
  const restoreAttachments = media.restore;
  const reasoning = useCodeReasoning(caps, currentModel, selected);
  const { restoreEffort } = reasoning;
  const [access, setAccess] = useState<{ scope: string; value: AccessChoice }>();
  const resetSingleTurn = () => {
    setAccess((previous) =>
      previous?.value.debugging === 'turn'
        ? { ...previous, value: { ...previous.value, debugging: 'off' } }
        : previous,
    );
  };
  const modelPicker = (locked = false) => (
    <ModelPicker
      models={(!id || (selected && caps?.turnModels)) && caps?.models?.length ? caps.models : [currentModel]}
      model={currentModel}
      disabled={busy || locked}
      reasoning={reasoning}
      onEffortChange={resetSingleTurn}
      onModel={(value) => {
        resetSingleTurn();
        if (id) chooseTurn({ id, model: value });
        else selectModel(value);
      }}
    />
  );
  const review = selected?.review;
  const transcript = useRef<HTMLDivElement>(null);
  const attachTranscript = useScrollRegion(transcript);
  const newestTurn = useRef<HTMLDivElement>(null);
  const pages = useTurnPages(api, selected, transcript);
  const chosen = inspected?.id === id ? inspected.activity : undefined;
  const agentTurn = chosen
    ? selected?.history?.find(t => t.activity?.id === chosen.id)?.activity ?? chosen
    : selected?.history?.reduceRight<CodeActivity | undefined>(
        (found, turn) => found ?? (turn.activity?.agents?.length ? turn.activity : undefined),
        undefined,
      );
  const turnCount = pages.total;
  const currentActivity = selected?.history?.at(-1)?.activity;
  const context =
    currentModel === (selected?.history?.at(-1)?.model ?? selected?.model)
      ? currentActivity?.context
      : undefined;
  const reportedStop =
    selected?.state === 'stopped' &&
    currentActivity?.status === 'stopped' &&
    selected.history?.at(-1)?.summary === selected.message;
  const hasCompaction = useMemo(
    () =>
      selected?.compaction &&
      selected.history?.some((turn) =>
        turn.activity?.entries.some(
          (item) => item.kind === 'compaction' && item.at === selected.compaction?.at,
        ),
      ),
    [selected?.compaction, selected?.history],
  );
  // File actions need the latest checkout and dirty-buffer checks, including
  // when the user has been typing since this transcript was rendered.
  const fileAction = useRef<(path: string) => void>(undefined);
  useLayoutEffect(() => {
    fileAction.current = (path) => {
      inspect('Files');
      void perform('open', path);
    };
  });
  const openTurnFile = useCallback((path: string) => fileAction.current?.(path), []);
  useLayoutEffect(() => {
    const viewport = transcript.current;
    if (!viewport) return;
    const latest = newestTurn.current;
    if (turnCount && !latest) return;
    // Move only on task changes and new turns. Streaming and polling must not
    // pull someone away from an earlier message they are reading.
    viewport.scrollTop =
      turnCount > 1 && latest
        ? viewport.scrollTop + latest.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12
        : 0;
  }, [selected?.id, turnCount]);
  const patches = useMemo(() => parseDiff(review), [review]);
  const ready = selected?.state === 'review' && !busy;
  const active = waiting(selected);
  const canSteer = !!(
    !media.files.length &&
    caps?.steering &&
    selected?.steerable &&
    selected.attempt &&
    selected.state === 'running' &&
    !selected.approval &&
    !selected.routine
  );
  const scope = JSON.stringify([id, target, selected?.version]);
  const destination = caps?.targets.find((t) => t.id === (selected?.targetId ?? target));
  const canEdit = !!(!id && caps?.agentEdits && destination && (!destination.local || caps.localAgentEdits));
  const shared = canEdit && !!caps?.sharedAgentEdits;
  const scopeChoice = workspace ?? (shared ? 'shared' : 'advice');
  const agentWorkspace = delegation && canEdit && (scopeChoice === 'isolated' || (scopeChoice === 'shared' && shared))
    ? scopeChoice : undefined;
  const agentEdits = agentWorkspace ? true : undefined;
  const canConfigure = !selected?.routine && (!id || !!selected);
  const canDebug = !!(canConfigure && destination?.agentDebug);
  const sessionAccess = !!(caps?.sessionPermissions && canConfigure);
  const tools = sessionAccess ? (destination?.autoApproveTools ?? []) : [];
  const saved = sessionAccess ? selected?.permissions : undefined;
  const permissions: AccessChoice =
    !active && access?.scope === scope
      ? access.value
      : {
          debugging: saved?.debug && canDebug ? 'session' : 'off',
          autoApprove: !!saved?.autoApprove && tools.length > 0,
        };
  const targetGrant = caps?.targets.find((t) => t.id === selected?.targetId);
  const local = targetGrant?.local;
  const worktree = useWorktreeState(
    api,
    id,
    local && selected?.state === 'review' ? review?.revision : undefined,
    reload,
    selected?.version,
    caps?.worktreeStatus,
  );
  const issue = worktreeIssue(worktree);
  const inspecting = !id && caps?.targets.find((t) => t.id === target)?.local;
  const inspection = useInspection(api, inspecting ? target : undefined);
  const interactive = caps?.interactive && targetGrant?.interactive;
  useEffect(() => {
    const saveDraft = () => {
      if (!caps || drafts.pending) return;
      drafts.keep({
        scope: caps.draftScope,
        sessionId: id,
        target: id ? (selected?.targetId ?? '') : target,
        model: currentModel,
        reasoningEffort: reasoning.requested,
        prompt,
        files: buffers,
        attachments: media.files,
        delegation,
        agentEdits,
        agentWorkspace,
        taskRequest: taskRequest.current,
      });
    };
    window.addEventListener('code-access-ended', saveDraft);
    return () => window.removeEventListener('code-access-ended', saveDraft);
  }, [drafts, caps, id, selected?.targetId, target, currentModel, reasoning.requested, prompt, buffers, media.files, delegation, agentEdits, agentWorkspace]);
  const watch = selected?.state === 'running' && selected.attempt ? selected.id : undefined;
  useEffect(() => {
    if (!watch) return;
    let controller: AbortController | undefined;
    let timer: number | undefined;
    let backoff = 1000;
    // A stream is a short-lived notification channel. A reconnect reads a fresh
    // snapshot of the same task. It never creates or resubmits a turn.
    function connect() {
      controller?.abort();
      window.clearTimeout(timer);
      if (!watch || document.hidden || !navigator.onLine) return;
      const next = new AbortController();
      controller = next;
      void api
        .watch(watch, next.signal, (item) => {
          if (!next.signal.aborted) {
            backoff = 1000;
            accept(item);
          }
        })
        .catch(() => {
          // Snapshot polling continues while the stream is unavailable.
        })
        .finally(() => {
          if (next.signal.aborted) return;
          timer = window.setTimeout(connect, backoff);
          backoff = Math.min(backoff * 2, 15000);
        });
    }
    connect();
    window.addEventListener('online', connect);
    window.addEventListener('offline', connect);
    document.addEventListener('visibilitychange', connect);
    return () => {
      controller?.abort();
      window.clearTimeout(timer);
      window.removeEventListener('online', connect);
      window.removeEventListener('offline', connect);
      document.removeEventListener('visibilitychange', connect);
    };
  }, [api, watch]);
  const pending = useRef<{ key: string; requestId: string } | undefined>(undefined);
  const guidance = useRef<SteeringRequest | undefined>(undefined);
  const steeringPost = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => steeringPost.current?.abort(), []);

  // The stream can beat a stalled POST, even if a queued turn has already started.
  useEffect(() => {
    const sent = guidance.current;
    if (!sent || !selected || !hasSteeringReceipt(selected, sent)) return;
    guidance.current = undefined;
    steeringPost.current?.abort();
    type((draft) => (draft === sent.prompt ? '' : draft));
    warn((old) => (old === guidanceWarning ? '' : old));
  }, [selected]);
  const refreshNow = useCallback(() => refresh((n) => n + 1), []);
  const hasDraft = !!(dirty || prompt || media.files.length);
  const openTask = useCallback(
    (next: string, followVoice = false) => {
      if (!followVoice) resetMedia();
      delegate(undefined);
      setWorkspace(undefined);
      setAccess(undefined);
      taskRequest.current = undefined;
      setRecoveryNotice('');
      rememberSelection(next);
      history.replaceState(null, '', next ? '?session=' + encodeURIComponent(next) : location.pathname);
      focus(false);
      setFragment(undefined);
      setLaunchPage(undefined);
      setStandalone(false);
      setBrowserLease(undefined);
      pending.current = undefined;
      steeringPost.current?.abort();
      guidance.current = undefined;
      anchor(undefined);
      chooseTurn(undefined);
      select(next);
      setSession(undefined);
      if (!followVoice) type('');
      edit(undefined);
      confirm('');
      note('');
      decision.current = undefined;
      merge(false);
      setInspected(undefined);
      cmd('');
      result('');
      warn('');

      if (innerWidth < 1150) nav(false);
      show(innerWidth >= 1000 && next ? 'Changes' : undefined);
    },
    [edit, resetMedia],
  );

  const pick = useCallback(
    (next: string, followVoice = false) => {
      if ((busy && !followVoice) || next !== selectionId(next)) return;
      if (next === id && next) {
        if (innerWidth < 1150) nav(false);
        return;
      }
      if (!followVoice && hasDraft && !window.confirm('Discard the unsaved draft?')) return;
      openTask(next, followVoice);
    },
    [busy, id, hasDraft, openTask],
  );

  function accept(s: CodeSession) {
    setSession((prev) => {
      if (prev?.id !== s.id || prev.version < s.version) return s;
      if (prev.version === s.version &&
          JSON.stringify(prev.browserActivity) !== JSON.stringify(s.browserActivity)) {
        return { ...prev, browserActivity: s.browserActivity };
      }
      return prev;
    });
  }
  useEffect(() => {
    const abort = new AbortController(),
      options = { signal: abort.signal };
    let timer: number;
    async function poll() {
      if (document.hidden || abort.signal.aborted) return;
      try {
        const c = await api.capabilities(options);
        if (abort.signal.aborted) return;
        setCaps(c);
        if (!c) {
          setSession(undefined);
          edit(undefined);
          result('');
          return;
        }
        if (drafts.pending) {
          let recovered: CodeSession | undefined;
          const saved = await drafts.recover(
            c.draftScope,
            c.targets.map((t) => t.id),
            async (sid) => {
              try {
                recovered = await api.get(sid, options);
                return recovered;
              } catch (error) {
                if ([403, 404].includes((error as { status: number }).status)) return;
                throw error;
              }
            },
            abort.signal,
          );
          if (abort.signal.aborted) return;
          if (saved) {
            taskRequest.current = saved.taskRequest;
            restoreAttachments(saved.attachments ?? []);
            if (!saved.sessionId && saved.delegation && c.delegationModes?.includes(saved.delegation))
              delegate(saved.delegation);
            if (!saved.sessionId && saved.delegation) {
              setWorkspace(saved.agentEdits ? (saved.agentWorkspace ?? 'isolated') : 'advice');
            }
            choose(saved.target);
            if (c.models?.includes(saved.model)) {
              selectModel(saved.model);
              restoreEffort(saved.model, saved.reasoningEffort);
              if (saved.sessionId) chooseTurn({ id: saved.sessionId, model: saved.model });
            }
            type(saved.prompt);
            if (recovered) {
              accept(recovered);
              select(recovered.id);
              rememberSelection(recovered.id);
              if (saved.files.length) {
                restore(saved.files);
                show('Files');
              }
              if (saved.prompt || saved.files.length || saved.attachments?.length) {
                setRecoveryNotice('Draft recovered. Review any changes before saving.');
              }
              return;
            }
            setRecoveryNotice('Draft recovered. Review before sending.');
          }
        }
        const preferred = defaultModel(c.draftScope);
        selectModel((old) =>
          c.models?.includes(old)
            ? old
            : preferred && c.models?.includes(preferred)
              ? preferred
              : (c.model ?? ''),
        );
        choose((old) => repositorySelection(old, c.targets));
        const item = id
          ? await api.get(id, options).catch((e) => {
              if (e.status === 404 || e.status === 403) return undefined;
              throw e;
            })
          : undefined;
        if (abort.signal.aborted) return;
        warn((old) => (old.includes('offline') ? '' : old));
        if (item) accept(item);
        else if (id) {
          openTask('');
          warn('This task is no longer available.');
        }
        timer = window.setTimeout(poll, waiting(item) ? 1500 : 8000);
      } catch {
        if (!abort.signal.aborted) {
          warn('Workspace offline. Retrying…');
          timer = window.setTimeout(poll, 5000);
        }
      }
    }
    const reconnect = () => {
      if (!document.hidden) {
        warn('');
        refreshNow();
      }
    };
    void poll();
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', reconnect);
    return () => {
      abort.abort();
      clearTimeout(timer);
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', reconnect);
    };
  }, [api, id, reload, edit, openTask, drafts, restore, restoreAttachments, restoreEffort, refreshNow]);
  const filePage = useFilePage(api, id, review?.revision, pane === 'Files' && !draft && ready);
  const openingFile = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => openingFile.current?.abort(), [id]);
  useEffect(() => {
    if (pane !== 'Files') openingFile.current?.abort();
  }, [pane]);
  useEffect(() => {
    if (!hasDraft) return;
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [hasDraft]);
  function inspect(name?: Pane) {
    setLaunchPage(undefined);
    if (!name) focus(false);
    show(name);
    if (innerWidth < 1150) nav(false);
  }
  async function perform(kind: string, path?: string, hunk?: string) {
    if (actionBusy || (sendingGuidance && kind !== 'stop')) return;
    if (
      worktree !== 'current' &&
      ['commit', 'save', 'delete', 'stage', 'unstage', 'stageHunk', 'unstageHunk'].includes(kind)
    ) {
      warn(issue?.[1] ?? 'Verifying the worktree. Please try again.');
      return;
    }
    if (action && decision.current !== selected?.version) {
      warn('This session changed. Review the latest version first.');
      return;
    }
    if (dirty && !['save', 'open', 'stop', 'comment'].includes(kind)) {
      warn('Save or discard your file edit first.');
      return;
    }
    if (kind === 'open' && path) {
      warn('');
      if (buffers.some((b) => b.file.path === path)) {
        modelFiles.select(path);
        return;
      }
      // Opening a file is a read. Avoid copying the previous editor's contents
      // into a write retry key or invalidating the entire task list.
      const request = new AbortController();
      openingFile.current = request;
      working(true);
      try {
        const value = await api.file(id, path, request.signal);
        if (!request.signal.aborted) edit(value);
      } catch {
        if (!request.signal.aborted) warn('Could not open the file. Refresh the task and try again.');
      } finally {
        if (request === openingFile.current) {
          openingFile.current = undefined;
          working(false);
        }
      }
      return;
    }
    const version = selected?.version ?? 0;
    if (kind === 'steer') {
      if (!canSteer || !selected?.attempt || !prompt.trim() || steeringPost.current) return;
      const attempt = selected.attempt;
      const sent = prepareSteering(guidance.current, { id, attempt, prompt }, requestId);
      const post = new AbortController();
      guidance.current = sent;
      steeringPost.current = post;
      setRecoveryNotice('');
      setSendingGuidance(true);
      warn('');
      pages.follow();
      try {
        const value = await api.steer(id, { requestId: sent.requestId, attempt, prompt }, post.signal);
        if (!post.signal.aborted) {
          accept(value);
          if (!hasSteeringReceipt(value, sent)) warn(guidanceWarning);
        }
      } catch (error) {
        if (!post.signal.aborted) {
          const changed = (error as { status?: number })?.status === 409;
          warn(changed ? 'The turn changed. Review your draft before sending again.' : guidanceWarning);
        }
      } finally {
        steeringPost.current = undefined;
        setSendingGuidance(false);
        if (!post.signal.aborted) refreshNow();
      }
      return;
    }
    if (kind === 'task') {
      if (media.unsupported) return;
      if (
        !prompt.trim() ||
        (id ? !selected || selected.state === 'blocked' : !target || (inspecting && !inspection.data))
      )
        return;
      taskRequest.current = prepareTask(
        taskRequest.current,
        {
          id,
          version,
          prompt,
          allowDebug: canDebug && !active && permissions.debugging === 'turn',
          delegation: id ? undefined : delegation,
          agentEdits,
          agentWorkspace,
          attachmentIds: media.files.length ? media.files.map(item => item.info.id) : undefined,
          permissions:
            sessionAccess && !active && (permissions.debugging === 'session' || permissions.autoApprove)
              ? {
                  debug: canDebug && permissions.debugging === 'session',
                  autoApprove: permissions.autoApprove && tools.length > 0,
                }
              : undefined,
          model: currentModel,
          reasoningEffort: reasoning.requested,
          target: selected?.targetId ?? target,
          override,
          attempt: selected?.state === 'running' ? selected.attempt : undefined,
          expectedBase: inspecting ? inspection.data?.base : undefined,
        },
        requestId,
      );
    } else {
      const key = JSON.stringify([
        id,
        version,
        kind,
        hunk,
        target,
        currentModel,
        path,
        locationHint,
        prompt,
        body,
        kind === 'save' ? text : undefined,
        command,
      ]);
      if (pending.current?.key !== key) pending.current = { key, requestId: requestId() };
    }
    const operation = kind === 'task' ? taskRequest : pending;
    const base = { version, requestId: operation.current!.requestId };
    setRecoveryNotice('');
    working(true);
    warn('');
    try {
      if (kind === 'delete' && draft) {
        const saved = await api.save(id, { ...base, ...draft, content: '', remove: true });
        accept(saved);
        if (modelFiles.current) modelFiles.close(modelFiles.current, true);
        confirm('');
      } else if (kind === 'save' && draft) {
        const value = await api.save(id, { ...base, ...draft, content: text });
        accept(value);
        const updated = await api.file(id, draft.path);
        edit(updated);
      } else if (kind === 'terminal') {
        const r = await api.command(id, { ...base, command });
        result('$ ' + command + '\n' + r.output + '\nExit ' + r.exitCode);
        cmd('');
        accept(r.session);
      } else if (kind === 'stop') {
        accept(await api.stop(id, { ...base, attempt: selected?.attempt }));
      } else if (kind === 'task') {
        const request = taskRequest.current!;
        await media.send();
        const value = await submitTask(api, request);
        resetMedia();
        delegate(undefined);
        setWorkspace(undefined);
        pages.follow();
        setAccess(undefined);
        type('');
        edit(undefined);
        chooseTurn(undefined);
        select(value.id);
        rememberSelection(value.id);
        history.replaceState(null, '', '?session=' + encodeURIComponent(value.id));
        accept(value);
      } else if (kind === 'snapshot' && selected?.interruptedBase) {
        const r = await api.action(id, { ...base, action: 'snapshot', revision: selected.interruptedBase });
        accept(r);
        inspect('Changes');
      } else if (review) {
        const r = await api.action(id, {
          ...base,
          action: kind,
          hunk,
          path: kind === 'comment' ? locationHint?.path : path,
          line: kind === 'comment' ? locationHint?.line : undefined,
          revision: review.revision,
          body,
          checkpoint: kind === 'restore' ? body : undefined,
        });
        accept(r);
        note('');
        confirm('');
        if (kind === 'restore') edit(undefined);
      }
      operation.current = undefined;
      refreshNow();
    } catch (e) {
      if (kind === 'task' && (e as { status?: number })?.status === 409) taskRequest.current = undefined;
      warn(e instanceof Error ? e.message : 'Request failed. Check status before retrying.');
      refreshNow();
    } finally {
      working(false);
    }
  }
  const checkResult = verification(review?.checks ?? []);
  const currentChecks = selected?.state === 'review' && worktree === 'current' && !!review;
  const verified = currentChecks && !review.truncated && checkResult.kind === 'passed';
  const status =
    selected?.state !== 'review'
      ? selected?.state
      : worktree === 'checking'
        ? 'Verifying worktree…'
        : issue
          ? issue[0]
          : review?.truncated
            ? 'Review incomplete'
            : checkResult.label;
  const CheckIcon = active
    ? FiRefreshCw
    : verified
      ? FiCheckCircle
      : currentChecks && checkResult.kind === 'failed'
        ? FiXCircle
        : currentChecks && checkResult.kind === 'missing'
          ? FiClock
          : FiAlertCircle;
  const tone = verified
    ? 'positive'
    : currentChecks && checkResult.kind === 'failed'
      ? 'check-failed'
      : 'muted';
  const disconnect = () => {
    if (!hasDraft || window.confirm('Discard the unsaved draft and disconnect?')) logout();
  };
  const composer = useRef<HTMLTextAreaElement>(null);
  const insertTurn = useCallback<InsertTurn>((mode, text) => {
    const field = composer.current;
    if (!field || field.disabled) return 'The composer is unavailable. Copy the message instead.';

    const merged = appendTurn(field.value, mode, text);
    if (merged === undefined) return 'Too long for this draft. Copy a shorter excerpt instead.';

    type(merged);
    field.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (composer.current !== field || field.value !== merged || document.activeElement !== field) return;
      field.setSelectionRange(merged.length, merged.length);
      field.scrollTop = field.scrollHeight;
    });
    return mode === 'reuse' ? 'Added to draft' : 'Quoted in draft';
  }, []);

  const addTranscript = useCallback((message: string) => {
    const field = composer.current;
    if (!field || field.disabled) return 'Draft unavailable. Copy the transcript instead.';

    const next = field.value ? field.value + '\n' + message : message;
    if (next.length > field.maxLength) return 'Too long for this draft. Copy the transcript instead.';

    type(next);
    field.focus();
    return 'Added to draft';
  }, []);

  const speech = useSpeech({
    showLatest: pages.follow,
    addTranscript,
    api,
    id,
    scope: caps?.draftScope,
    title: selected?.repository ?? destination?.name ?? 'New task',
    models: caps?.models ?? [],
    model,
    selectModel,
    light,
    toggle,
    logout: disconnect,
    disabled: busy || !!(id && !selected) || !destination || !!(inspecting && !inspection.data),
    newTask:
      !id && target
        ? {
            targetId: target,
            delegation,
            agentEdits,
            agentWorkspace,
            model: currentModel,
            reasoningEffort: reasoning.requested,
            expectedBase: inspecting ? inspection.data?.base : undefined,
            permissions: sessionAccess
              ? {
                  autoApprove: permissions.autoApprove && tools.length > 0,
                  debug: canDebug && permissions.debugging === 'session',
                }
              : undefined,
          }
        : undefined,
    follow: (task) => {
      if (!id && !dirty) pick(task, true);
      refreshNow();
    },
    refreshTask: refreshNow,
  });
  const { playing, stop } = speech.sound;
  useEffect(() => {
    if (!playing || !selected) return;
    const prefix = selected.id + ':';
    const index = playing.startsWith(prefix) ? Number(playing.slice(prefix.length)) : undefined;
    const { historyStart, history } = pages.page;
    // Don't leave audio playing with its Stop control on an evicted page.
    if (
      index === undefined ? !pages.latest : index < historyStart || index >= historyStart + history.length
    ) {
      stop();
    }
  }, [pages.latest, pages.page, playing, selected, stop]);
  useEffect(() => {
    running(!!active || speech.inCall);
    return () => running(false);
  }, [active, running, speech.inCall]);
  return (
    <SpeechContext.Provider value={speech.sound}>
      {speech.modal}
      {caps?.projects && linked && (
        <Suspense fallback={<span role="status">Opening linked tasks…</span>}>
          <LinkedTasks
            api={api}
            caps={caps}
            rows={rows}
            current={id}
            close={() => showLinked(false)}
            open={(next) => {
              showLinked(false);
              pick(next);
              refreshNow();
            }}
            refresh={refreshNow}
          />
        </Suspense>
      )}
      {caps?.routines && routines && (
        <Routines
          api={api}
          capabilities={caps}
          onClose={() => showRoutines(false)}
          onStarted={(row) => {
            showRoutines(false);
            pick(row.id);
            refreshNow();
          }}
        />
      )}
      {side && (
        <>
          <button className="veil" aria-label="Dismiss navigation" tabIndex={-1} onClick={() => nav(false)} />
          <aside
            aria-label="Task navigation"
            onKeyDown={(event) => {
              if (drawerOpen && event.key === 'Escape' && !document.querySelector('dialog[open]')) {
                event.stopPropagation();
                nav(false);
              }
            }}
          >
            <header>
              <img src={mark} alt="" />
              GAIA Code
              <button ref={hideButton} title="Hide sidebar" className="icon" onClick={() => nav(false)}>
                <FiSidebar />
              </button>
            </header>
            <button className="project" disabled={busy} onClick={() => pick('')}>
              <FiPlus /> New task
            </button>
            {caps?.projects && rows.length > 1 && (
              <button
                className="project"
                style={{ marginTop: 0 }}
                title={hasDraft ? 'Save or discard the draft first' : undefined}
                disabled={busy || hasDraft}
                onClick={() => showLinked(true)}
              >
                <FiGitMerge /> Linked tasks
              </button>
            )}
            {caps?.routines && (
              <button
                className="project"
                style={{ marginTop: 0 }}
                disabled={busy}
                onClick={() => showRoutines(true)}
              >
                <FiClock /> Routines
              </button>
            )}
            <label className="search">
              <FiSearch />
              <input
                aria-label="Search tasks"
                value={search}
                placeholder="Search tasks"
                onChange={(e) => filter(e.target.value)}
              />
            </label>
            <Navigation
              api={api}
              enabled={!!caps?.projects}
              archive={caps?.archive}
              canRename={caps?.renameSessions}
              refresh={refreshNow}
              rows={navigation}
              stale={stale}
              search={search}
              id={id}
              busy={busy}
              pick={pick}
            />

            <footer className="code-device">
              <button className="icon" onClick={toggle} title="Switch theme">
                {light ? <FiMoon /> : <FiSun />}
              </button>
              {speech.settings}
              <button className="icon" title="Disconnect" onClick={disconnect}>
                <FiLogOut /> Disconnect
              </button>
            </footer>
          </aside>
        </>
      )}
      <main ref={conversation} inert={conversationCovered} hidden={workspaceOnly && full}>
        <header>
          <button
            ref={navButton}
            hidden={side}
            className="icon"
            title="Show sidebar"
            onClick={() => nav(true)}
          >
            <FiSidebar />
          </button>
          <strong>{selected?.repository ?? 'New task'}</strong>
          <small className="crumb" title={selected?.branch}>
            {selected?.branch.slice(0, 13)}
          </small>
          {local && (
            <small className="crumb" title={selected?.host}>
              {selected?.host}
            </small>
          )}
          <button
            className="icon"
            title="Refresh"
            onClick={() => {
              warn('');
              refreshNow();
            }}
          >
            <FiRefreshCw />
          </button>
          {selected && (
            <button
              className="icon"
              title="Toggle review"
              onClick={() =>
                inspect(
                  pane ? undefined : openTools.includes(lastPane.current) ? lastPane.current : 'Changes',
                )
              }
            >
              <FiColumns />
            </button>
          )}
        </header>
        {speech.inline}
        <div
          className="scroll"
          ref={attachTranscript}
          aria-busy={pages.loading}
          role="region"
          aria-label={id ? 'Task conversation' : 'New task instructions'}
        >
          <article>
            {recoveryNotice && <p role="status">{recoveryNotice}</p>}
            {error && <p role="alert">{error}</p>}
            {!id && !speech.inCall && (
              <div className="intro">
                <img src={mark} alt="" />
                <h1>What are we building?</h1>
                <p>Choose an approved repository. Changes stay on a separate branch until you review them.</p>
              </div>
            )}
            {caps === null && <p>Code access is unavailable.</p>}
            {selected?.routine?.kind === 'checks' && !selected.history?.length && (
              <h2 className="routine-title">{selected.title}</h2>
            )}
            {pages.failed === 'earlier' && (
              <button className="history-retry" onClick={pages.retry}>
                Couldn’t load earlier messages · Retry
              </button>
            )}
            {selected?.history && (
              <ConversationTurns
                key={selected.id}
                id={selected.id}
                model={selected.model}
                message={selected.message}
                history={pages.page.history}
                inspectAgents={inspectAgents}
                start={pages.page.historyStart}
                latest={pages.latest}
                api={api}
                newestTurn={newestTurn}
                insertTurn={
                  !busy &&
                  (!active ||
                    canSteer ||
                    (selected.state === 'running' && selected.attempt && !selected.queuedPrompt))
                    ? insertTurn
                    : undefined
                }
                openFile={ready ? openTurnFile : undefined}
              />
            )}
            {pages.failed === 'later' && (
              <button className="history-retry" onClick={pages.retry}>
                Couldn’t load newer messages · Retry
              </button>
            )}
            <div className="current-work" hidden={!pages.latest}>
              {speech.transcript}
              {selected?.compaction && !hasCompaction && (
                <small
                  className="context-progress"
                  role="status"
                  title={new Date(selected.compaction.at).toLocaleString()}
                >
                  <FiRefreshCw aria-hidden="true" />
                  {selected.compaction.state === 'compacting'
                    ? 'Compacting context…'
                    : selected.compaction.state === 'compacted'
                      ? 'Context automatically compacted'
                      : 'Context compaction was interrupted'}
                </small>
              )}
              {selected?.browserActivity && caps?.browserSessions && (
                <button className="browser-activity-card" onClick={() => {setStandalone(false); inspect('Browser');}}>
                  <FiGlobe aria-hidden />
                  <span><strong>{selected.browserActivity.target}</strong>
                  <small>{selected.browserActivity.controller === 'agent' ? 'Agent has control' : 'You have control'} · View activity</small></span>
                  <FiChevronRight aria-hidden />
                </button>
              )}
              {!!selected?.debugEvidence?.length && (
                <details
                  className="debug-evidence"
                  onToggle={(event) => {
                    if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'start' });
                  }}
                >
                  <summary>
                    Browser evidence · {selected.debugEvidence.length}{' '}
                    {selected.debugEvidence.length === 1 ? 'capture' : 'captures'}
                  </summary>
                  {selected.debugEvidence.map((item) => (
                    <figure key={item.label}>
                      <figcaption>
                        {item.label} · {item.revision.slice(0, 10)}
                      </figcaption>
                      <img
                        alt={item.label + ' browser snapshot'}
                        src={'data:image/jpeg;base64,' + item.jpeg}
                      />
                    </figure>
                  ))}
                </details>
              )}
              {selected && (
                <>
                  {!reportedStop &&
                    (!active || currentActivity?.status !== 'running' || selected.state === 'stopping') && (
                      <div role="status" className={'check-state ' + tone}>
                        <CheckIcon /> {status} {active && ' · ' + selected.message}
                      </div>
                    )}
                  {selected.routine?.kind === 'checks' &&
                    !selected.history?.length &&
                    !active &&
                    selected.state !== 'blocked' &&
                    selected.message &&
                    selected.message.replace(/\.$/, '') !== status && <p>{selected.message}</p>}
                  {currentChecks && (
                    <small className="check-hint">
                      Revision {review.revision.slice(0, 9)} ·{' '}
                      {review.truncated
                        ? 'Review all changes before publishing.'
                        : checkResult.hint || review.checks.length + ' passed'}
                    </small>
                  )}
                  {issue && <p role="status">{issue[1]}</p>}
                  {local && selected.state === 'review' && interactive && (
                    <WorkingFolder key={selected.id} id={selected.id} host={selected.host} api={api} />
                  )}
                  {selected.state === 'blocked' && <p role="alert">{selected.message}</p>}
                  {selected.state === 'blocked' &&
                    !review &&
                    interactive &&
                    selected.interruptedBase &&
                    caps?.actions?.includes('snapshot') && (
                      <button disabled={busy} onClick={() => perform('snapshot')}>
                        Inspect retained changes
                      </button>
                    )}
                  {selected.state === 'blocked' &&
                    review &&
                    interactive &&
                    caps?.actions?.includes('recover') && (
                      <button disabled={busy} onClick={() => perform('recover')}>
                        Verify retained checkout
                      </button>
                    )}
                  {review && (
                    <>
                      <div className="summary">
                        <button onClick={() => inspect('Changes')}>
                          <FiFileText />
                          {review.files?.length ?? 0} changed {review.files?.length === 1 ? 'file' : 'files'}{' '}
                          {!!patches.length && !review.truncated && <Stats files={patches} />}
                          <span>View diff</span>
                        </button>
                        <button onClick={() => inspect('Checks')}>
                          <CheckIcon className={tone} />
                          Verification <span className={tone}>{status}</span>
                        </button>
                      </div>
                      {selected.comments?.map((c, i) => (
                        <blockquote key={i}>
                          {c.path && (
                            <small>
                              {c.path}
                              {c.line ? ' · Line ' + c.line : ''}
                            </small>
                          )}
                          {c.body}
                          <small>
                            {c.revision === review.revision ? 'This revision' : 'Earlier revision'}
                          </small>
                        </blockquote>
                      ))}
                      {ready && (
                        <div className="ops">
                          <button disabled={!!dirty} onClick={() => perform('rerun')}>
                            <FiPlay /> {review.checks.length ? 'Rerun checks' : 'Run checks'}
                          </button>
                          {caps?.rebase &&
                            interactive &&
                            !local &&
                            !dirty &&
                            selected.commitSha &&
                            !selected.pushed &&
                            selected.commitRevision === review.revision && (
                              <RebaseDialog
                                api={api}
                                session={selected}
                                key={selected.id}
                                saved={(updated) => {
                                  accept(updated);
                                  edit(undefined);
                                }}
                              />
                            )}
                          {[
                            'comment',
                            ...(verified &&
                            review.files?.length &&
                            selected.commitRevision !== review.revision
                              ? ['commit']
                              : []),
                            ...(!selected.github &&
                            selected.destination &&
                            selected.commitSha &&
                            selected.pushed !== selected.commitSha &&
                            selected.commitRevision === review.revision &&
                            verified
                              ? ['push']
                              : []),
                            ...(interactive &&
                            !local &&
                            selected.checkpoints?.some((c) => c !== review.revision)
                              ? ['restore']
                              : []),
                          ].map((k) => (
                            <button
                              key={k}
                              onClick={() => {
                                decision.current = selected.version;
                                note('');
                                anchor(undefined);
                                confirm(k);
                              }}
                            >
                              {k[0].toUpperCase() + k.slice(1)}
                            </button>
                          ))}
                        </div>
                      )}
                      {!!caps?.ci && selected.github && selected.pushed && (
                        <Checks key={selected.id + selected.pushed} api={api} session={selected} />
                      )}
                      {selected.pullRequest ? (
                        <a href={selected.pullRequest} rel="noreferrer" target="_blank">
                          View draft PR
                        </a>
                      ) : selected.github && selected.commitSha ? (
                        <small>Confirm GitHub publication in GAIA Assistant.</small>
                      ) : null}
                      {selected.commitSha && (
                        <p className="muted">
                          {selected.pushed === selected.commitSha ? 'Pushed' : 'Committed'} ·{' '}
                          {selected.commitSha.slice(0, 12)}
                        </p>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </article>
        </div>
        {selected && (
          <TaskRequests
            key={selected.id}
            callMount={speech.inCall ? speech.mountReader : undefined}
            api={api}
            id={selected.id}
            icon={<FiHelpCircle />}
            approval={caps?.toolApprovals ? selected.approval : undefined}
            question={caps?.questions ? selected.question : undefined}
            refresh={refreshNow}
          />
        )}
        <form
          className={active ? 'composer active-composer' : 'composer'}
          onSubmit={(e) => {
            e.preventDefault();
            if (speech.inCall && !id) return;
            if (active && (!selected?.attempt || selected.queuedPrompt || selected.state !== 'running'))
              return;
            if (!inspecting || inspection.data) void perform('task');
          }}
        >
          {expiryWarning && (
            <small className="pairing-notice" role="status">
              Pair again after{' '}
              {new Date(expiryWarning).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} to
              continue here. Tasks keep running.
            </small>
          )}
          {!id && (
            <div className="code-destination">
              <label>
                Repository
                <select
                  aria-label="Repository"
                  value={target}
                  disabled={busy || speech.inCall}
                  onChange={(e) => {
                    setAccess(undefined);
                    choose(e.target.value);
                    setWorkspace(undefined);
                    delegate(undefined);
                  }}
                >
                  {!target && (
                    <option value="" disabled>
                      {caps?.targets.length ? 'Choose a repository' : 'No repositories available'}
                    </option>
                  )}
                  {caps?.targets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {caps.targets.some((other) => other.id !== t.id && other.name === t.name)
                        ? ' · ' + t.branch + ' · ' + t.host
                        : ''}
                    </option>
                  ))}
                </select>
              </label>
              {destination && (
                <span className="code-host" role="status">
                  <FiGitBranch aria-hidden="true" />
                  <span>
                    Base <b>{destination.branch}</b>
                  </span>
                  <span>
                    Runs on{' '}
                    <b
                      title={
                        destination.local
                          ? 'The approved computer hosts this checkout'
                          : 'GAIA manages an isolated checkout in Docker'
                      }
                    >
                      {destination.host}
                    </b>
                  </span>
                </span>
              )}
            </div>
          )}
          {inspecting && <LocalStatus status={inspection} />}
          {active ? (
            <>
              {selected?.queuedPrompt && (
                <div className="queued-followup" role="status">
                  <small>
                    <FiClock /> Up next · {selected.queuedModel ?? selected.model}
                    {selected.queuedReasoningEffort && ' · ' + reasoningLabel(selected.queuedReasoningEffort)}
                  </small>
                  <p>{selected.queuedPrompt}</p>
                  {selected.queuedAttachments?.map(item => <small key={item.id}>{item.name}</small>)}
                </div>
              )}
              <DraftFiles draft={media} busy={busy} />
              {(!selected?.queuedPrompt || canSteer) && selected?.state === 'running' && selected.attempt && (
                <textarea
                  ref={composer}
                  aria-label="Follow-up"
                  rows={1}
                  placeholder={
                    canSteer
                      ? selected.queuedPrompt
                        ? 'Guide the current task…'
                        : 'Steer this task or queue a follow-up…'
                      : 'Queue a follow-up…'
                  }
                  maxLength={promptLimit}
                  disabled={busy}
                  value={prompt}
                  onPaste={media.paste}
                  onChange={(e) => type(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      if (e.shiftKey) {
                        if (canSteer) void perform('steer');
                      } else e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              )}
              <div className="composer-actions">
                <span className="composer-tools">
                  {selected?.state === 'running' && !selected.queuedPrompt &&
                    <FilePicker draft={media} busy={busy} />}
                  {selected?.state === 'stopping' ? (
                    <small>Stopping…</small>
                  ) : selected?.queuedPrompt ? (
                    <small>{canSteer ? 'Current task' : 'Queued'}</small>
                  ) : (
                    modelPicker()
                  )}
                  <ContextMeter usage={context} />
                  {speech.button}
                </span>
                <span className="composer-buttons">
                  {canSteer && prompt.trim() && (
                    <button
                      type="button"
                      className="steer-action"
                      aria-label="Steer current task"
                      aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
                      title="Guide this run at the next model step (Ctrl + Shift + Enter)"
                      disabled={busy || !!dirty}
                      onClick={() => perform('steer')}
                    >
                      {sendingGuidance ? 'Sending…' : 'Steer'}
                    </button>
                  )}
                  {selected?.state === 'running' &&
                    selected.attempt &&
                    !selected.queuedPrompt &&
                    prompt.trim() && (
                      <button
                        type="submit"
                        className="queue-action"
                        aria-label="Queue follow-up"
                        aria-keyshortcuts="Control+Enter Meta+Enter"
                        title="Run a separate follow-up after this task (Ctrl + Enter)"
                        disabled={busy || !!dirty || media.unsupported}
                      >
                        <FiCornerDownLeft aria-hidden="true" />
                        <span>Queue</span>
                      </button>
                    )}
                  <button
                    type="button"
                    className="stop-action"
                    title="Stop task"
                    aria-label="Stop task"
                    disabled={actionBusy || selected?.state === 'stopping'}
                    onClick={() => perform('stop')}
                  >
                    <FiSquare fill="currentColor" />
                  </button>
                </span>
              </div>
            </>
          ) : (
            <>
              <DraftFiles draft={media} busy={busy} />
              <textarea
                ref={composer}
                onPaste={media.paste}
                className={id && prompt.includes('\n') ? 'multiline' : undefined}
                value={prompt}
                disabled={busy}
                rows={3}
                maxLength={promptLimit}
                placeholder={id ? 'Ask for a follow-up…' : 'Describe a change or ask about the code…'}
                aria-label="Task description"
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="composer-actions">
                <span className="turn-settings">
                  <FilePicker draft={media} busy={busy} />
                  {!id && (
                    <DelegationPicker
                      modes={caps?.delegationModes}
                      editable={canEdit}
                      shared={shared}
                      workspace={agentWorkspace}
                      local={!!destination?.local}
                      setWorkspace={setWorkspace}
                      value={delegation}
                      change={value => {
                        delegate(value);
                        if (!value) setWorkspace(undefined);
                      }}
                      busy={busy || speech.inCall}
                    />
                  )}
                  {(!active || saved) && (canDebug || tools.length > 0 || saved) && (
                    <SessionAccess
                      busy={busy || (speech.inCall && !id)}
                      debug={canDebug}
                      tools={tools}
                      supportsSessions={sessionAccess}
                      active={!!active}
                      value={permissions}
                      onChange={(value) => setAccess({ scope, value })}
                      revoke={
                        saved && selected
                          ? async () => {
                              try {
                                await api.revokePermissions(selected.id, selected.version);
                                setAccess(undefined);
                              } catch {
                                warn('Unable to revoke permissions. Refresh and try again.');
                              } finally {
                                refreshNow();
                              }
                            }
                          : undefined
                      }
                    />
                  )}
                  {modelPicker(speech.inCall && !id)}
                </span>
                <span className="composer-buttons">
                  <ContextMeter usage={context} />
                  {speech.button}
                  <button type="submit"
                    className="primary"
                    title="Send task"
                    aria-label="Send task"
                    disabled={
                      media.unsupported ||
                      busy ||
                      !!dirty ||
                      !prompt.trim() ||
                      (!id && (!target || speech.inCall)) ||
                      (inspecting && !inspection.data) ||
                      !!(id && !selected) ||
                      selected?.state === 'blocked'
                    }
                  >
                    <FiArrowUp />
                  </button>
                </span>
              </div>
            </>
          )}
        </form>
      </main>
      {pane && selected && !full && <Divider inert={drawerOpen} />}
      {pane && selected && (
        <section className={'right' + (full ? ' focused' : '')} aria-label="Workspace" inert={drawerOpen}>
          <Tabs
            key={id}
            pane={pane}
            open={openTools}
            update={setOpenTools}
            inspect={inspect}
            files={modelFiles}
            busy={busy}
            interactive={!!interactive}
            terminal={!local || !!targetGrant?.shell}
            browser={!!caps?.browserSessions || (!!targetGrant?.shell && !local)}
            chat={!!caps?.sideChat}
            agents={!!(selected.delegation || agentTurn || caps?.delegationModes?.length)}
            focus={full}
            expand={focus}
          />
          {speech.inCall && (stacked || full) && <div ref={speech.mount} className="call-slot" />}
          {error && <p role="alert">{error}</p>}
          <div hidden={pane !== 'Changes'} className="change-page">
            <Changes
              key={'changes-' + id}
              visible={pane === 'Changes'}
              branch={patches}
              api={api}
              session={selected}
              edit={!!interactive}
              ready={ready && !dirty && worktree === 'current'}
              scoped={!!caps?.reviewScopes}
              ranges={!!(caps?.ranges && interactive && !local)}
              refresh={refreshNow}
              open={(path) => {
                inspect('Files');
                void perform('open', path);
              }}
              hunks={!!caps?.actions?.includes('stageHunk') && caps.actions.includes('unstageHunk')}
              stage={(action, path, range) => perform(action, path, range)}
              comment={(path, line) => {
                anchor({ path, line });
                decision.current = selected.version;
                note('');
                confirm('comment');
              }}
            />
          </div>
          {caps?.sideChat && (
            <div className="side-chat" key={'discussion-' + id} hidden={pane !== 'Side chat'}>
              <SideChat api={api} id={id} visible={pane === 'Side chat'} />
            </div>
          )}

          {pane === 'Checks' && <CheckReports review={review} dismiss={() => inspect()} />}
          {(pane === 'Agents' || openTools.includes('Agents')) && (
            <AgentPanel
              key={id + ':' + agentTurn?.id}
              visible={pane === 'Agents'}
              openFile={ready && interactive && worktree === 'current' ? openTurnFile : undefined}
              mode={selected.delegation}
              agents={agentTurn?.agents}
              editing={selected.agentEdits}
              workspace={selected.agentWorkspace}
              session={id}
              activity={agentTurn?.id}
              api={api}
            />
          )}
          {interactive && pane === 'Files' && (
            <div className="files">
              {draft ? (
                <>
                  <FileDocument
                    key={draft.path}
                    api={api}
                    session={selected}
                    model={modelFiles}
                    patch={patches.find((patch) => patch.path === draft.path)}
                    ready={ready && worktree === 'current'}
                    fragment={fragment?.path === draft.path ? fragment.value : undefined}
                    onNavigated={() => setFragment((current) => (current === fragment ? undefined : current))}
                    open={(path, value) => {
                      setFragment({ path, value });
                      modelFiles.view('preview', path);
                      void perform('open', path);
                    }}
                    save={() => void perform('save')}
                    requestDelete={() => {
                      decision.current = selected.version;
                      confirm('delete');
                    }}
                    merge={caps?.mergePreview && !local ? () => merge(true) : undefined}
                    debug={
                      targetGrant?.shell && !local
                        ? () => {
                            setStandalone(true);
                            inspect('Browser');
                            setLaunchPage(draft.path);
                          }
                        : undefined
                    }
                  />
                  {merging && (
                    <MergeDialog
                      key={id}
                      api={api}
                      id={id}
                      version={selected.version}
                      file={draft}
                      dismiss={() => merge(false)}
                      saved={(session, updated) => {
                        accept(session);
                        merge(false);
                        refreshNow();
                        if (updated) edit(updated);
                        else {
                          if (modelFiles.current) modelFiles.close(modelFiles.current, true);
                          warn('Saved. Reopen the file to reload its contents.');
                        }
                      }}
                    />
                  )}
                </>
              ) : (
                <>
                  <NewFile
                    key={id}
                    ready={ready && worktree === 'current' && !filePage.loading && !filePage.error}
                    exists={(path) =>
                      filePage.files.includes(path) || modelFiles.buffers.some((b) => b.file.path === path)
                    }
                    create={(path) => {
                      warn('');
                      edit({ path, revision: 'new', content: '' });
                    }}
                  />
                  <FileBrowser {...filePage} ready={ready} open={(p) => perform('open', p)} />
                </>
              )}
              {caps?.draftScope && selected.targetId && (
                <TabDraft
                  key={id}
                  api={api}
                  scope={caps.draftScope}
                  target={selected.targetId}
                  id={id}
                  ready={ready && worktree === 'current'}
                  buffers={buffers}
                  restore={restore}
                  working={working}
                />
              )}
            </div>
          )}
          {pane === 'Browser' &&
            (interactive && caps?.browserSessions && !standalone ? (
              <SharedBrowser key={'shared-' + id} api={api} task={id} dirty={!!dirty}
                ready={selected?.state === 'review' && !!selected.review} refresh={refreshNow}
                localPreview={!local && targetGrant?.shell ? () => setStandalone(true) : undefined} />
            ) : interactive && !local && targetGrant?.shell ? (
              <>
              {caps?.browserSessions && !browserLease && <button className="shared-local"
                onClick={() => setStandalone(false)}>Back to shared browser</button>}
              <LiveBrowser
                key={'browser-' + id}
                api={api}
                session={selected}
                launchPage={launchPage}
                initialLease={browserLease}
                remember={setBrowserLease}
                ready={ready && worktree === 'current'}
                dirty={!!dirty}
                terminal={(path) => {
                  inspect('Terminal');
                  setLaunchPage(path);
                }}
              />
              </>
            ) : (
              <p role="status">This workspace does not offer an isolated browser.</p>
            ))}
          {interactive && !local && pane === 'Terminal' && (
            <Extensions
              key={id + ':extensions'}
              api={api}
              session={selected}
              ready={ready && !dirty}
              options={caps?.extensions?.filter((e) => e.targetId === selected.targetId) ?? []}
            />
          )}
          {interactive && pane === 'Terminal' && targetGrant?.shell && (
            <Shell
              local={local}
              vt={caps?.vt}
              key={'shell-' + id}
              session={selected}
              api={api}
              launchPage={launchPage}
              browse={
                local
                  ? undefined
                  : (lease) => {
                      setStandalone(true);
                      setBrowserLease(lease.id);
                      inspect('Browser');
                    }
              }
            />
          )}
          {interactive && !local && pane === 'Terminal' && !targetGrant?.shell && (
            <form
              className="terminal"
              onSubmit={(e) => {
                e.preventDefault();
                void perform('terminal');
              }}
            >
              <p>
                <FiTerminal /> Isolated command
              </p>
              <small>
                Each command runs in a fresh copy for up to 30 seconds. No network. File changes here are
                discarded.
              </small>
              <pre ref={scrollRegion} role="region" aria-label="Command output">
                {output}
              </pre>
              <input
                aria-label="Command"
                placeholder="Enter a command"
                value={command}
                onChange={(e) => cmd(e.target.value)}
              />
              <button type="submit" disabled={!ready || !command.trim()}>Run command</button>
            </form>
          )}
        </section>
      )}
      {action && selected && (
        <ReviewDecision
          api={api}
          selected={selected}
          version={decision.current}
          action={action}
          busy={busy}
          error={issue && ['commit', 'delete'].includes(action) ? issue[1] : error}
          body={body}
          note={note}
          close={() => confirm('')}
          submit={() => void perform(action)}
          draft={draft}
          locationHint={locationHint}
        />
      )}
    </SpeechContext.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<Access Studio={Studio} />);
