import { useBrowserPrompt } from './state/useBrowserPrompt';
import { displayBranch } from './components/navigation/navigationRows';
import { usePairingTarget } from './state/usePairingTarget';
import { RelatedTasks } from './components/linked/RelatedTasks';
import { useSpeech } from './speech/useSpeech';
import { passedOnRetry } from '@gaia-framework/code-preview-client/attention';
import { initialSelection, rememberSelection, repositorySelection, selectionId } from './state/selection';
import { SpeechContext } from './speech/AnswerActions';
import { defaultModel } from './speech/settings/Preferences';
import { ConversationTurns } from './components/conversation/ConversationTurns';
import { appendTurn, promptLimit, type InsertTurn } from './components/conversation/turnDraft';
import { SessionAccess, type AccessChoice } from './components/repository/SessionAccess';
import { TabDraft } from './components/editor/TabDraft';
import { RebaseDialog } from './components/review/RebaseDialog';
import { ReviewActions } from './components/review/ReviewActions';
import { nextReviewAction } from './components/review/actions';
import { verification, verificationDetail, workspaceStatus } from './components/review/verification';
import { MergeDialog } from './components/review/MergeDialog';
import { Extensions } from './components/tools/Extensions';
import {
  type InterruptedDraft,
  type SteeringRequest,
  type TaskRequest,
  type WorkspaceOptions,
  hasSteeringReceipt,
  prepareSteering,
  prepareTask,
  submitTask,
} from './state/drafts';
import { useFilePage } from './components/files/useFilePage';
import {
  Routines,
  TaskRequests,
  ModelPicker,
  ContextMeter,
  useCodeReasoning,
  occurrenceKeys,
  FailureRecovery,
  useTurnPages,
  reasoningLabel,
  scrollRegion,
  useScrollRegion,
  GitHubReview,
  TaskBranchField,
  GithubRepositories,
} from '@gaia-framework/code-preview-client/react';
import {
  worktreeIssue,
  LocalStatus,
  checkoutRenderer,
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
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DraftFiles, FilePicker } from './attachments/Attachments';
import { useAttachments } from './attachments/useAttachments';
import { isActiveTask, taskLabels } from './state/taskStatus';
import { AgentPanel, DelegationPicker } from './agents/Agents';
import {
  findAgentTurn,
  latestActivity,
  runningId,
  selectTurnModel,
  sessionPermissions,
  taskSelection,
  taskState,
  workspaceChoice,
} from './state/workbenchChoices';
import {
  type CodeActivity,
  type DelegationMode,
  parseDiff,
  CodeClient,
  nativeCodeLink,
  taskDestination,
  type CodeCapabilities,
  type Organization,
  type CodeSession,
} from '@gaia-framework/code-preview-client';
import {
  FiArrowUp,
  FiCornerDownLeft,
  FiSquare,
  FiCheckCircle,
  FiClock,
  FiGitBranch,
  FiColumns,
  FiSmartphone,
  FiFileText,
  FiGitMerge,
  FiGithub,
  FiHelpCircle,
  FiXCircle,
  FiAlertCircle,
  FiLogOut,
  FiMoon,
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
import type { TaskFilter } from './components/navigation/navigationRows';
import { useTaskList } from './components/navigation/useTaskList';
import { CheckReports, Tabs, SideChat, type Pane } from './components/layout/Panels';

const LinkedTasks = lazy(() => import('./components/linked/LinkedTasks'));
const mark = new URL('./gaia.svg', import.meta.url).href;
const requestId = () => crypto.randomUUID();
const guidanceWarning = 'Guidance unconfirmed. Check the conversation before retrying.';
const checkoutConflict = 'Couldn’t start the task. Check the branch in Workspace settings and try again.';

function accessPrefix(mode?: string) {
  if (mode === 'full') return 'Full access · ';
  return mode === 'read' ? 'Read-only · ' : '';
}

function fileLabel(count: number) {
  if (!count) return 'Changes';
  return count === 1 ? '1 changed file' : count + ' changed files';
}

function reviewChecks(selected: CodeSession | undefined, worktree: ReturnType<typeof useWorktreeState>,
  ready: boolean, dirty: boolean) {
  const review = selected?.review;
  const checkResult = verification(review?.checks ?? []);
  const currentChecks = selected?.state === 'review' && worktree === 'current' && !!review;
  const checksAvailable = ready && selected?.checkConfigured !== false && !!review && !dirty && (worktree === 'current' || worktree === 'changed');
  const verified = currentChecks && !review.truncated && checkResult.kind === 'passed';
  return { checkResult, currentChecks, checksAvailable, verified };
}

function reviewRevision(selected: CodeSession | undefined, local?: boolean) {
  return local && (selected?.state === 'review' || selected?.failure?.retryCheck) ? selected.review?.revision : undefined;
}

function composerHead(selected: CodeSession | undefined, active: boolean, inCall: boolean) {
  if (active || inCall || selected?.state !== 'review' || !selected.github || selected.mergedSha) return undefined;
  return selected.pushed === selected.commitSha ? selected.pushed : undefined;
}

function composerPlaceholder(chatOnly: boolean, target: string, id: string) {
  if (chatOnly) return target === '@chat' ? 'Ask a question or name a repository…' : 'What should GAIA do in this repository?';
  return id ? 'Ask for a follow-up…' : 'Describe a change or ask about the code…';
}

function browserDraftKey(trusted: boolean | undefined, scope: string | undefined, target: string, id: string, blocked: boolean) {
  if (!trusted || !scope || !target || blocked) return;
  return JSON.stringify([scope, id, target]);
}

function availableModels(id: string, selected: CodeSession | undefined, caps: CodeCapabilities | null | undefined, model: string) {
  if (id && !(selected && caps?.turnModels)) return [model];
  return caps?.models?.length ? caps.models : [model];
}

type ScopedAccess = { scope: string; value: AccessChoice };

function idleAccess(active: boolean, scope: string, access?: ScopedAccess) {
  return !active && access?.scope === scope ? access.value : undefined;
}

function Studio({
  expiryWarning,
  running,
  drafts,
  api,
  logout,
  trusted,
  light,
  toggle,
}: Readonly<{
  expiryWarning?: number;
  running: (value: boolean) => void;
  drafts: InterruptedDraft;
  api: CodeClient;
  trusted?: boolean;
  logout: () => void;
  light: boolean;
  toggle: () => void;
}>) {
  const [org, setOrg] = useState<Organization>();
  const [merging, setMerging] = useState(false);
  const [linked, setLinked] = useState(false);
  const [routines, setRoutines] = useState(false);
  const [caps, setCaps] = useState<CodeCapabilities | null>();
  const [id, setId] = useState(initialSelection);
  const [model, setModel] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<string>(),
    [session, setSession] = useState<CodeSession>(),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState<TaskFilter>('all');
  const [attach, setAttach] = useState<{ id: string; target: string }>();
  const [options, setOptions] = useState<WorkspaceOptions>({});
  const [repositoriesOpen, setRepositoriesOpen] = useState(false);
  const integrations = usePairingTarget(!id || repositoriesOpen);
  const [branch, setBranch] = useState('');
  const [side, setSide] = useState(innerWidth >= 1150),
    [overlay, setOverlay] = useState(innerWidth < 1150),
    [stacked, setStacked] = useState(innerWidth < 880),
    [pane, setPane] = useState<Pane | undefined>(innerWidth >= 1000 ? 'Changes' : undefined);
  const [openTools, setOpenTools] = useState<Pane[]>(['Changes']);
  const [inspected, setInspected] = useState<{ id: string; activity: CodeActivity }>();
  const inspectAgents = useCallback((activity: CodeActivity) => {
    setInspected({ id, activity });
    setPane('Agents');
    if (innerWidth < 1150) setSide(false);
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
      setSide(desktop.matches);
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
    const drawer = hideButton.current?.closest('aside');
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.stopPropagation();
      // Let the native search field clear before the drawer closes.
      if (event.target instanceof HTMLInputElement && event.target.type === 'search' && event.target.value) return;
      setSide(false);
    };
    hideButton.current?.focus();
    drawer?.addEventListener('keydown', dismiss);
    return () => {
      drawer?.removeEventListener('keydown', dismiss);
      trigger?.focus();
    };
  }, [drawerOpen]);
  const [actionBusy, setActionBusy] = useState(false),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  const workspaceError = error && (
    <div ref={scrollRegion} className="workspace-error" role="alert">{error}</div>
  );
  const [sendingGuidance, setSendingGuidance] = useState(false);
  const busy = actionBusy || sendingGuidance;
  const [prompt, setPrompt] = useState(''),
    [command, setCommand] = useState(''),
    [output, setOutput] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  useEffect(() => {
    if (!trusted) return;
    const verify = () => setRecoveryNotice(
      'In GAIA Assistant, open Code → Devices → Paired devices and choose Verify again. Then retry your action.',
    );
    window.addEventListener('code-verification-needed', verify);
    return () => window.removeEventListener('code-verification-needed', verify);
  }, [trusted]);
  const taskRequest = useRef<TaskRequest | undefined>(undefined);
  const modelFiles = useBuffers();
  const [launchPage, setLaunchPage] = useState<string>();
  const [standalone, setStandalone] = useState(false);
  const [browserLease, setBrowserLease] = useState<string>();
  const [fragment, setFragment] = useState<{ path: string; value?: string }>();
  const { draft, edit, text, dirty, restore, buffers } = modelFiles;

  const [action, setAction] = useState(''),
    [body, setBody] = useState('');
  const [full, setFull] = useState(false);
  useEffect(() => {
    const w = Number(localStorage.getItem('code-width'));
    if (w >= 32 && w <= 68) document.documentElement.style.setProperty('--code-width', w + 'vw');
  }, []);
  const [locationHint, setLocationHint] = useState<{ path: string; line?: number }>();
  const decision = useRef<number | undefined>(undefined);

  const { selected, openingTask, listScope } = taskSelection(id, session, caps);
  const { target, chatOnly, chooseTarget, branchName, suggestion, targetGrant, destination } =
    taskDestination(caps, selected, id, selectedTarget ?? '', attach, branch);
  const promptTarget = id ? selected?.targetId : target;
  const discardBrowserPrompt = useBrowserPrompt(
    browserDraftKey(trusted, caps?.draftScope, promptTarget ?? '', id, !!drafts.pending),
    prompt, setPrompt,
  );
  const { rows, navigation, stale, loading, refreshOrder } = useTaskList(
    api,
    listScope,
    reload,
    selected,
  );
  const headerTask = openingTask ? rows.find((task) => task.id === id) : selected;
  const conversation = useRef<HTMLElement>(null);
  const workspaceButton = useRef<HTMLButtonElement>(null);
  const workspaceOnly = !!pane && !!selected && !selected.chatOnly && (stacked || full);
  const conversationCovered = drawerOpen || workspaceOnly;

  // A native popover lives above the rest of the app. Dismiss it when a
  // breakpoint change moves the conversation behind the workspace.
  useLayoutEffect(() => {
    if (!conversationCovered) return;
    conversation.current?.querySelectorAll<HTMLElement>('[popover]').forEach((popup) => {
      if (typeof popup.hidePopover === 'function' && popup.matches(':popover-open')) popup.hidePopover();
    });
  }, [conversationCovered]);

  const [choice, setChoice] = useState<{ id: string; model: string }>();
  const { currentModel, override } = selectTurnModel(id, selected, caps, choice, model);
  const media = useAttachments(api, chatOnly ? undefined : caps, currentModel);
  const [delegation, setDelegation] = useState<DelegationMode>();
  const [workspace, setWorkspace] = useState<'shared' | 'isolated' | 'advice'>();
  const resetMedia = media.reset;
  const restoreAttachments = media.restore;
  const reasoning = useCodeReasoning(caps, currentModel, selected);
  const { restoreEffort } = reasoning;
  const [access, setAccess] = useState<ScopedAccess>();
  const resetSingleTurn = () => {
    setAccess((previous) =>
      previous?.value.debugging === 'turn'
        ? { ...previous, value: { ...previous.value, debugging: 'off' } }
        : previous,
    );
  };
  const modelPicker = (locked = false) => (
    <ModelPicker
      models={availableModels(id, selected, caps, currentModel)}
      model={currentModel}
      disabled={busy || locked}
      reasoning={reasoning}
      onEffortChange={resetSingleTurn}
      onModel={(value) => {
        resetSingleTurn();
        if (id) setChoice({ id, model: value });
        else setModel(value);
      }}
    />
  );
  const review = selected?.review;
  const transcript = useRef<HTMLElement>(null);
  const attachTranscript = useScrollRegion(transcript);
  const newestTurn = useRef<HTMLDivElement>(null);
  const followingTurn = useRef(false);
  const pages = useTurnPages(api, selected, transcript);
  const agentTurn = findAgentTurn(id, inspected, selected);
  const turnCount = pages.total;
  const { currentActivity, context, reportedStop } = latestActivity(selected, currentModel);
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
  const positionTranscript = useEffectEvent(() => {
    const viewport = transcript.current;
    if (!viewport) return;
    const latest = newestTurn.current;
    if (turnCount && !latest) return;
    if (selected?.state === 'review') {
      viewport.scrollTop = viewport.scrollHeight;
      return;
    }
    viewport.scrollTop =
      turnCount > 1 && latest
        ? viewport.scrollTop + latest.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12
        : 0;
  });
  useLayoutEffect(() => {
    positionTranscript();
    followingTurn.current = true;
  }, [selected?.id, turnCount]);

  useLayoutEffect(() => {
    // A reply and its review card arrive without changing the number of turns.
    // Bring short replies into view once. Keep the beginning of long replies
    // visible, and leave readers in older messages where they are.
    const viewport = transcript.current;
    const latest = newestTurn.current;
    if (!viewport || !latest || selected?.state !== 'review' || !followingTurn.current) return;
    const offset = latest.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    const distance = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    // A short answer can fit with its review card while the prompt sits
    // just above the viewport. Keep the final controls clear of the composer.
    if (distance <= offset + 120) viewport.scrollTop = viewport.scrollHeight;
    else if (offset > 12) viewport.scrollTop += offset - 12;
  }, [selected?.state]);
  // Keep the latest result above the composer when the pane reflows. Don't
  // move someone reading earlier turns or opening a disclosure in the card.
  useLayoutEffect(() => {
    const viewport = transcript.current;
    if (!viewport || selected?.state !== 'review') return;
    let width = viewport.clientWidth;
    let height = viewport.clientHeight;
    const resize = new ResizeObserver(() => {
      if (width === viewport.clientWidth && height === viewport.clientHeight) return;
      width = viewport.clientWidth;
      height = viewport.clientHeight;
      if (followingTurn.current) viewport.scrollTop = viewport.scrollHeight;
    });
    resize.observe(viewport);
    return () => resize.disconnect();
  }, [selected?.id, selected?.state]);

  const pulls = useMemo(() => [selected?.pullRequest, ...(selected?.relatedTasks ?? []).map(task => task.pullRequest)],
    [selected?.pullRequest, selected?.relatedTasks]);
  const patches = useMemo(() => parseDiff(review), [review]);
  const readOnly = (id ? selected : options)?.accessMode === 'read';
  const { active, ready: canReview, canSteer } = taskState(selected, caps, busy, media.files.length);
  const ready = canReview && !readOnly;
  const scope = JSON.stringify([id, target, selected?.version]);
  const { canEdit, shared, agentWorkspace, agentEdits } = workspaceChoice(id, caps, destination, delegation, workspace);
  const { canDebug, sessionAccess, tools, permissions, saved } = sessionPermissions(
    id, caps, selected, destination, idleAccess(active, scope, access),
  );
  const local = targetGrant?.local;
  const worktree = useWorktreeState(
    api,
    id,
    reviewRevision(selected, local),
    reload,
    selected?.version,
    caps?.worktreeStatus,
  );
  const issue = worktreeIssue(worktree);
  const inspecting = chooseTarget && destination?.local;
  const inspection = useInspection(api, inspecting ? target : undefined, options.baseBranch);
  useEffect(() => {
    // A specific checkout warning replaces the generic conflict notice.
    if (inspection.moved || inspection.failed || !inspecting) {
      setError(old => old === checkoutConflict ? '' : old);
    }
  }, [inspection.moved, inspection.failed, inspecting]);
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
        branchName,
        taskRequest: taskRequest.current,
      });
    };
    window.addEventListener('code-access-ended', saveDraft);
    return () => window.removeEventListener('code-access-ended', saveDraft);
  }, [drafts, caps, id, selected?.targetId, target, currentModel, reasoning.requested, prompt, buffers, media.files, delegation, agentEdits, agentWorkspace, branchName]);
  const watch = runningId(selected);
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
    setPrompt((draft) => (draft === sent.prompt ? '' : draft));
    setError((old) => (old === guidanceWarning ? '' : old));
  }, [selected]);
  const refreshNow = useCallback(() => setReload((n) => n + 1), []);
  const hasDraft = !!(dirty || prompt || media.files.length);
  const openTask = useCallback(
    (next: string, followVoice = false) => {
      if (!followVoice) resetMedia();
      setDelegation(undefined);
      setWorkspace(undefined);
      setAccess(undefined);
      taskRequest.current = undefined;
      setRecoveryNotice('');
      rememberSelection(next);
      history.replaceState(null, '', next ? '?session=' + encodeURIComponent(next) : location.pathname);
      setFull(false);
      setFragment(undefined);
      setLaunchPage(undefined);
      setStandalone(false);
      setBrowserLease(undefined);
      pending.current = undefined;
      steeringPost.current?.abort();
      guidance.current = undefined;
      setLocationHint(undefined);
      setChoice(undefined);
      setBranch(''); setOptions({});
      setAttach(undefined);
      setId(next);
      setSession(undefined);
      if (!followVoice) {
        discardBrowserPrompt();
        setPrompt('');
      }
      edit();
      setAction('');
      setBody('');
      decision.current = undefined;
      setMerging(false);
      setInspected(undefined);
      setCommand('');
      setOutput('');
      setError('');

      if (innerWidth < 1150) setSide(false);
      setPane(innerWidth >= 1000 && next ? 'Changes' : undefined);
    },
    [edit, resetMedia, discardBrowserPrompt],
  );

  const pick = useCallback(
    (next: string, followVoice = false) => {
      if ((busy && !followVoice) || next !== selectionId(next)) return;
      if (next === id && next) {
        if (innerWidth < 1150) setSide(false);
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
          (JSON.stringify(prev.browserActivity) !== JSON.stringify(s.browserActivity) ||
           JSON.stringify(prev.relatedTasks) !== JSON.stringify(s.relatedTasks))) {
        return { ...prev, browserActivity: s.browserActivity, relatedTasks: s.relatedTasks };
      }
      return prev;
    });
  }
  useEffect(() => {
    const abort = new AbortController(),
      options = { signal: abort.signal };
    let timer: number;

    async function recoverDraft(c: CodeCapabilities) {
      let recovered: CodeSession | undefined;
      const saved = await drafts.recover(
        c.draftScope,
        c.targets.map((t) => t.id).concat(c.repositoryOptional ? ['@chat'] : []),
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
      if (!saved) return false;

      taskRequest.current = saved.taskRequest;
      restoreAttachments(saved.attachments ?? []);
      if (!saved.sessionId && saved.delegation && c.delegationModes?.includes(saved.delegation))
        setDelegation(saved.delegation);
      if (!saved.sessionId && saved.delegation) {
        setWorkspace(saved.agentEdits ? (saved.agentWorkspace ?? 'isolated') : 'advice');
      }
      setSelectedTarget(saved.target);
      setBranch(saved.branchName ?? '');
      if (c.models?.includes(saved.model)) {
        setModel(saved.model);
        restoreEffort(saved.model, saved.reasoningEffort);
        if (saved.sessionId) setChoice({ id: saved.sessionId, model: saved.model });
      }
      setPrompt(saved.prompt);
      if (!recovered) {
        setRecoveryNotice('Draft recovered. Review before sending.');
        return false;
      }

      accept(recovered);
      setId(recovered.id);
      rememberSelection(recovered.id);
      if (saved.files.length) {
        restore(saved.files);
        setPane('Files');
      }
      if (saved.prompt || saved.files.length || saved.attachments?.length) {
        setRecoveryNotice('Draft recovered. Review any changes before saving.');
      }
      return true;
    }

    async function refreshTask(c: CodeCapabilities) {
      const preferred = defaultModel(c.draftScope);
      setModel((old) =>
        {
          if (c.models?.includes(old)) return old;
          if (preferred && c.models?.includes(preferred)) return preferred;
          return (c.model ?? '');
        },
      );
      setSelectedTarget((old) => repositorySelection(old, c.repositoryOptional
        ? [...c.targets, { id: '@chat' }] : c.targets));
      const item = id
        ? await api.get(id, options).catch((e) => {
            if (e.status === 404 || e.status === 403) return undefined;
            throw e;
          })
        : undefined;
      if (abort.signal.aborted) return;
      setError((old) => (old.includes('offline') ? '' : old));
      if (item) accept(item);
      else if (id) {
        openTask('');
        setError('This task is no longer available.');
      }
      timer = window.setTimeout(poll, isActiveTask(item) ? 1500 : 8000);
    }

    async function poll() {
      if (document.hidden || abort.signal.aborted) return;
      try {
        const c = await api.capabilities(options);
        if (abort.signal.aborted) return;
        setCaps(c);
        if (!c) {
          setSession(undefined);
          edit();
          setOutput('');
          return;
        }
        if (drafts.pending && await recoverDraft(c)) return;
        if (!abort.signal.aborted) await refreshTask(c);
      } catch {
        if (!abort.signal.aborted) {
          setError('Workspace offline. Retrying…');
          timer = window.setTimeout(poll, 5000);
        }
      }
    }
    const reconnect = () => {
      if (!document.hidden) {
        setError('');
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
  const filePage = useFilePage(api, id, review?.revision, canBrowseFiles());

  function canBrowseFiles() {
    return pane === 'Files' && !draft && ready;
  }
  const openingFile = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => openingFile.current?.abort(), [id]);
  useEffect(() => {
    if (pane !== 'Files') openingFile.current?.abort();
  }, [pane]);
  useEffect(() => {
    if (!hasDraft) return;
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [hasDraft]);
  function inspect(name?: Pane) {
    setLaunchPage(undefined);
    if (!name) {
      setFull(false);
      requestAnimationFrame(() => workspaceButton.current?.focus({ preventScroll: true }));
    }
    setPane(name);
    if (innerWidth < 1150) setSide(false);
  }

  function toggleWorkspace() {
    if (pane) inspect();
    else inspect(openTools.includes(lastPane.current) ? lastPane.current : 'Changes');
  }

  function canPerform(kind: string) {
    if (actionBusy || (sendingGuidance && kind !== 'stop')) return false;
    if (
      worktree !== 'current' &&
      ['commit', 'save', 'delete', 'stage', 'unstage', 'stageHunk', 'unstageHunk'].includes(kind)
    ) {
      setError(issue?.[1] ?? 'Verifying the worktree. Please try again.');
      return false;
    }
    if (action && decision.current !== selected?.version) {
      setError('This session changed. Review the latest version first.');
      return false;
    }
    if (dirty && !['save', 'open', 'stop', 'comment'].includes(kind)) {
      setError('Save or discard your file edit first.');
      return false;
    }
    return true;
  }

  async function openFile(path: string) {
    setError('');
    if (buffers.some((b) => b.file.path === path)) {
      modelFiles.select(path);
      return;
    }
    // Opening a file is a read. Avoid copying the previous editor's contents
    // into a write retry key or invalidating the entire task list.
    const request = new AbortController();
    openingFile.current = request;
    setActionBusy(true);
    try {
      const value = await api.file(id, path, request.signal);
      if (!request.signal.aborted) edit(value);
    } catch {
      if (!request.signal.aborted) setError('Could not open the file. Refresh the task and try again.');
    } finally {
      if (request === openingFile.current) {
        openingFile.current = undefined;
        setActionBusy(false);
      }
    }
  }

  async function steerTask() {
    if (!canSteer || !selected?.attempt || !prompt.trim() || steeringPost.current) return;
    const attempt = selected.attempt;
    const sent = prepareSteering(guidance.current, { id, attempt, prompt }, requestId);
    const post = new AbortController();
    guidance.current = sent;
    steeringPost.current = post;
    setRecoveryNotice('');
    setSendingGuidance(true);
    setError('');
    pages.follow();
    try {
      const value = await api.steer(id, { requestId: sent.requestId, attempt, prompt }, post.signal);
      if (!post.signal.aborted) {
        accept(value);
        if (!hasSteeringReceipt(value, sent)) setError(guidanceWarning);
      }
    } catch (error) {
      if (!post.signal.aborted) {
        const changed = (error as { status?: number })?.status === 409;
        setError(changed ? 'The turn changed. Review your draft before sending again.' : guidanceWarning);
      }
    } finally {
      steeringPost.current = undefined;
      setSendingGuidance(false);
      if (!post.signal.aborted) refreshNow();
    }
  }

  function turnPermissions() {
    if (readOnly || !sessionAccess || active) return undefined;
    if (permissions.debugging !== 'session' && !permissions.autoApprove) return undefined;
    return {
      debug: canDebug && permissions.debugging === 'session',
      autoApprove: permissions.autoApprove && tools.length > 0,
    };
  }

  function stageTask(version: number) {
    if (media.unsupported || !prompt.trim()) return false;
    if (id && (!selected || selected.state === 'blocked')) return false;
    if (chooseTarget && (!target || (inspecting && !inspection.data))) return false;
    if (chatOnly && (active || media.files.length > 0)) return false;

    taskRequest.current = prepareTask(
      taskRequest.current,
      {
        id,
        version,
        prompt,
        githubHead: composerHead(selected, active, speech.inCall),
        allowDebug: canDebug && !active && permissions.debugging === 'turn',
        delegation: id ? undefined : delegation,
        agentEdits,
        agentWorkspace,
        attachmentIds: media.files.length ? media.files.map(item => item.info.id) : undefined,
        permissions: turnPermissions(),
        model: currentModel,
        reasoningEffort: reasoning.requested,
        target: chooseTarget ? target : selected?.targetId ?? '',
        chatOnly,
        branchName,
        ...(chooseTarget && options),
        override,
        attempt: selected?.state === 'running' ? selected.attempt : undefined,
        expectedBase: inspecting ? inspection.data?.base : undefined,
      },
      requestId,
    );
    return true;
  }

  function stageAction(kind: string, version: number, path?: string, hunk?: string) {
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

  async function sendTask() {
    const request = taskRequest.current!;
    await media.send();
    const value = await submitTask(api, request);
    discardBrowserPrompt();
    resetMedia();
    setDelegation(undefined);
    setWorkspace(undefined);
    pages.follow();
    setAccess(undefined);
    setPrompt('');
    edit();
    setChoice(undefined);
    if (!id) refreshOrder();
    setBranch(''); setOptions({});
    setAttach(undefined);
    setId(value.id);
    rememberSelection(value.id);
    history.replaceState(null, '', '?session=' + encodeURIComponent(value.id));
    accept(value);
  }

  async function applyAction(
    kind: string,
    base: { version: number; requestId: string },
    path?: string,
    hunk?: string,
  ) {
    if (kind === 'delete' && draft) {
      const saved = await api.save(id, { ...base, ...draft, content: '', remove: true });
      accept(saved);
      if (modelFiles.current) modelFiles.close(modelFiles.current, true);
      setAction('');
    } else if (kind === 'save' && draft) {
      const value = await api.save(id, { ...base, ...draft, content: text });
      accept(value);
      const updated = await api.file(id, draft.path);
      edit(updated);
    } else if (kind === 'terminal') {
      const r = await api.command(id, { ...base, command });
      setOutput('$ ' + command + '\n' + r.output + '\nExit ' + r.exitCode);
      setCommand('');
      accept(r.session);
    } else if (kind === 'stop') {
      accept(await api.stop(id, { ...base, attempt: selected?.attempt }));
    } else if (kind === 'task') {
      await sendTask();
    } else if (kind === 'snapshot' && selected?.interruptedBase) {
      const r = await api.action(id, { ...base, action: 'snapshot', revision: selected.interruptedBase });
      accept(r);
      inspect('Changes');
    } else if (review) {
      await applyReviewAction(kind, base, review.revision, path, hunk);
    }
  }

  async function applyReviewAction(
    kind: string,
    base: { version: number; requestId: string },
    revision: string,
    path?: string,
    hunk?: string,
  ) {
    const r = await api.action(id, {
      ...base,
      action: kind,
      failureId: kind === 'rerun' ? selected?.failure?.id : undefined,
      hunk,
      path: kind === 'comment' ? locationHint?.path : path,
      line: kind === 'comment' ? locationHint?.line : undefined,
      revision,
      body,
      checkpoint: kind === 'restore' ? body : undefined,
    });
    accept(r);
    setBody('');
    setAction('');
    if (kind === 'restore') edit();
  }

  function actionFailure(kind: string, error: unknown) {
    if (kind === 'task' && (error as { status?: number })?.status === 409) {
      taskRequest.current = undefined;
      if (inspecting) inspection.recheck();
      if (inspecting && !id && caps?.customBranches) return checkoutConflict;
    }
    return error instanceof Error ? error.message : 'Request failed. Check status before retrying.';
  }

  async function perform(kind: string, path?: string, hunk?: string) {
    if (!canPerform(kind)) return;
    if (kind === 'open' && path) return openFile(path);
    if (kind === 'steer') return steerTask();

    const version = selected?.version ?? 0;
    if (kind === 'task') {
      if (!stageTask(version)) return;
    } else {
      stageAction(kind, version, path, hunk);
    }
    const operation = kind === 'task' ? taskRequest : pending;
    const base = { version, requestId: operation.current!.requestId };
    setRecoveryNotice('');
    setActionBusy(true);
    setError('');
    try {
      await applyAction(kind, base, path, hunk);
      operation.current = undefined;
      refreshNow();
    } catch (e) {
      setError(actionFailure(kind, e));
      refreshNow();
    } finally {
      setActionBusy(false);
    }
  }

  const { checkResult, currentChecks, checksAvailable, verified } = reviewChecks(selected, worktree, ready, !!dirty);
  const reviewStatus = () => {
    if (!selected) return undefined;
    if (selected.state !== 'review') return taskLabels[selected.state];
    if (worktree === 'checking') return 'Checking for local changes…';
    if (issue) return issue[0];
    if (selected.checkConfigured === false && !review?.checks.length) return 'No check configured';
    if (review?.truncated) return 'Review incomplete';
    const label = workspaceStatus(checkResult, !!selected.github && !!selected.pushed);
    return passedOnRetry(selected) ? label + ' on retry' : label;
  };

  const status = reviewStatus();
  const resolveCheckIcon = () => {
    if (active) return FiRefreshCw;
    if (worktree === 'checking') return FiClock;
    if (verified) return FiCheckCircle;
    if (currentChecks && checkResult.kind === 'failed') return FiXCircle;
    if (currentChecks && checkResult.kind === 'missing') return FiClock;
    return FiAlertCircle;
  };

  const CheckIcon = resolveCheckIcon();
  const reviewTone = () => {
    if (verified) return 'positive';
    if (currentChecks && checkResult.kind === 'failed') return 'check-failed';
    return 'muted';
  };

  const tone = reviewTone();
  const disconnect = () => {
    if (!hasDraft || window.confirm('Discard the unsaved draft and disconnect?')) logout();
  };
  const composer = useRef<HTMLTextAreaElement>(null);
  const insertTurn = useCallback<InsertTurn>((mode, text) => {
    const field = composer.current;
    if (!field || field.disabled) return 'The composer is unavailable. Copy the message instead.';

    const merged = appendTurn(field.value, mode, text);
    if (merged === undefined) return 'Too long for this draft. Copy a shorter excerpt instead.';

    setPrompt(merged);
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

    setPrompt(next);
    field.focus();
    return 'Added to draft';
  }, []);

  function newVoiceTask() {
    if (id || !target || chatOnly || options.accessMode === 'full') return;
    return {
      targetId: target,
      ...options,
      branchName,
      delegation,
      agentEdits,
      agentWorkspace,
      model: currentModel,
      reasoningEffort: reasoning.requested,
      expectedBase: inspecting ? inspection.data?.base : undefined,
      permissions: !readOnly && sessionAccess
        ? {
            autoApprove: permissions.autoApprove && tools.length > 0,
            debug: canDebug && permissions.debugging === 'session',
          }
        : undefined,
    };
  }

  function voiceUnavailable() {
    return busy || !!(id && !selected) || !destination || !!(inspecting && !inspection.data);
  }

  const speech = useSpeech({
    showLatest: pages.follow,
    addTranscript,
    api,
    id,
    scope: caps?.draftScope,
    title: selected?.repository ?? destination?.name ?? 'New task',
    models: caps?.models ?? [],
    model,
    selectModel: setModel,
    light,
    toggle,
    logout: disconnect,
    disabled: voiceUnavailable(),
    newTask: newVoiceTask(),
    follow: (task) => {
      if (!id && !dirty) {
        pick(task, true);
        refreshOrder();
      }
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
  const compactionStatus = () => {
    if (!selected?.compaction) return null;
    if (selected.compaction.state === 'compacting') return 'Compacting context…';
    if (selected.compaction.state === 'compacted') return 'Context automatically compacted';
    return 'Context compaction was interrupted';
  };

  const publishActions = () => {
    if (!selected) return null;
    if (selected.github) {
      return (
        <GitHubReview
          session={selected}
          api={api}
          canCheck={caps?.ci}
          inRepositoryList={!!(selected.parentTaskId || selected.relatedTasks?.length)}
          disabled={readOnly || !verified || busy || !!dirty}
          onUpdate={(value) => {
            if (value && value.id === id) accept(value);
            refreshNow();
          }}
        />
      );
    }
    return null;
  };

  const followUpHint = () => {
    if (!canSteer) return 'Queue a follow-up…';
    if (selected?.queuedPrompt) return 'Guide the current task…';
    return selected?.question ? 'Steer or queue…' : 'Steer this task or queue a follow-up…';
  };

  const stopLabel = () => {
    if (selected?.state === 'stopping') {
      return (
        <small>Stopping…</small>
      );
    }
    if (selected?.queuedPrompt) {
      return (
        <small>{canSteer ? 'Current task' : 'Queued'}</small>
      );
    }
    return (
      modelPicker()
    );
  };

  const browserContent = () => {
    if (!selected) return null;
    if (interactive && caps?.browserSessions && !standalone) {
      return (
        <SharedBrowser key={'shared-' + id} api={api} task={id} dirty={!!dirty}
          ready={selected?.state === 'review' && !!selected.review} refresh={refreshNow}
          localPreview={!local && targetGrant?.shell ? () => setStandalone(true) : undefined} />
      );
    }
    if (interactive && !local && targetGrant?.shell) {
      return (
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
      );
    }
    return (
      <p><output>This workspace does not offer an isolated browser.</output></p>
    );
  };

  const navigationPanel = () => {
    if (!side) return null;
    return (
      <>
        <button className="veil" aria-label="Dismiss navigation" tabIndex={-1} onClick={() => setSide(false)} />
        <aside aria-label="Task navigation">
          <header>
            <img src={mark} alt="" />
            <span>GAIA Code</span>
            <button ref={hideButton} title="Hide sidebar" className="icon" onClick={() => setSide(false)}>
              <FiSidebar />
            </button>
          </header>
          <button className="project" disabled={busy} onClick={() => pick('')}>
            <FiPlus /> New task
          </button>
          {caps?.managedRepositories && (
            <button className="project" style={{ marginTop: 0 }} disabled={busy}
              onClick={() => setRepositoriesOpen(true)}>
              <FiGithub /> Repositories
            </button>
          )}
          {caps?.projects && rows.length > 1 && (
            <button
              className="project"
              style={{ marginTop: 0 }}
              title={hasDraft ? 'Save or discard the draft first' : undefined}
              disabled={busy || hasDraft}
              onClick={() => setLinked(true)}
            >
              <FiGitMerge /> Linked tasks
            </button>
          )}
          {caps?.routines && (
            <button
              className="project"
              style={{ marginTop: 0 }}
              disabled={busy}
              onClick={() => setRoutines(true)}
            >
              <FiClock /> Routines
            </button>
          )}
          <label className="search">
            <FiSearch />
            <input
              type="search"
              aria-label="Search tasks"
              value={search}
              placeholder="Search tasks"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <Navigation
            api={api}
            data={org}
            setData={setOrg}
            recovery={caps?.failureRecovery}
            reload={reload}
            enabled={!!caps?.projects}
            archive={caps?.archive}
            canRename={caps?.renameSessions}
            refresh={refreshNow}
            rows={navigation}
            stale={stale}
            loading={loading || (caps === undefined && !error)}
            search={search}
            filter={filter}
            setFilter={setFilter}
            id={id}
            busy={busy}
            pick={pick}
          />

          <footer className="code-device">
            <button className="icon" onClick={toggle} title="Switch theme">
              {light ? <FiMoon /> : <FiSun />}
            </button>
            {speech.settings}
            <button className="icon" title={trusted ? "Sign out and forget this device" : "Disconnect"} onClick={disconnect}>
              <FiLogOut /> {trusted ? 'Sign out' : 'Disconnect'}
            </button>
          </footer>
        </aside>
      </>
    );
  };

  const workingFolder = selected && local && selected.state === 'review' && interactive && (
    <WorkingFolder key={selected.id} id={selected.id} host={selected.host} api={api} />
  );

  const reviewActions = () => {
    if (!review || !selected) return null;
    const commentKey = occurrenceKeys();
    const fileCount = review.files?.length ?? patches.length;
    const showDiff = fileCount > 0 || !!review.diff || review.truncated;
    const showChecks = (!readOnly && selected.state === 'review') || !!review.checks.length || !!issue;
    const related = !!(selected.parentTaskId || selected.relatedTasks?.length);
    const showResult = showDiff || showChecks || ready || workingFolder || related ||
      (selected.github && (selected.pushed || selected.commitSha || selected.pullRequest || selected.mergedSha));
    return (
      <>
        {showResult && <div className="revision-card">
          {(showDiff || showChecks) && <div className="summary">
            {showDiff && <button onClick={() => inspect('Changes')}>
              <FiFileText />
              {related ? selected.repository + ' · ' : ''}{fileLabel(fileCount)}{' '}
              {!!patches.length && !review.truncated && <Stats files={patches} />}
              <span className="review-link">
                <span>View diff</span>
                <FiChevronRight aria-hidden />
              </span>
            </button>}
            {showChecks && <button className="verification" onClick={() => inspect('Checks')}>
              {selected.state === 'review' ? <CheckIcon className={tone} aria-hidden /> : <FiClock aria-hidden />}
              <span className="check-label">
                <span aria-live="polite" className={tone}>
                  {selected.state === 'review' ? status : 'Saved checks'}
                </span>
                <small>{verificationDetail(review, currentChecks, checkResult)}</small>
              </span>
              <span className="review-link">
                <span>View checks</span>
                <FiChevronRight aria-hidden />
              </span>
            </button>}
          </div>}
          <RelatedTasks api={api} org={org} key={selected.id} session={selected} open={pick} disabled={busy}
            localStatus={local && !currentChecks ? status : undefined}>
            {publishActions()}
          </RelatedTasks>
          {(ready || workingFolder) && <div className="revision-tools">
            {workingFolder}
            {ready && (
              <ReviewActions
                key={selected.id + ':' + review.revision}
                primary={nextReviewAction(selected, review.revision, !!review.files?.length, verified)}
                hasResults={!!review.checks.length}
                canRestore={!!(interactive && !local && selected.checkpoints?.some((c) => c !== review.revision))}
                dirty={!!dirty}
                checksAvailable={checksAvailable}
                choose={(kind) => {
                  if (kind === 'rerun') {
                    void perform('rerun');
                    return;
                  }
                  decision.current = selected.version;
                  setBody('');
                  setLocationHint(undefined);
                  setAction(kind);
                }}
              >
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
                        edit();
                      }}
                    />
                  )}
              </ReviewActions>
            )}
          </div>}
        </div>}
        {selected.comments?.map((c) => (
          <blockquote key={commentKey(JSON.stringify([c.revision, c.path, c.line, c.body]))}>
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
        {!selected.github && selected.commitSha && (
          <p className="muted">
            {selected.pushed === selected.commitSha ? 'Pushed' : 'Committed'} ·{' '}
            {selected.commitSha.slice(0, 12)}
          </p>
        )}
      </>
    );
  };

  const currentTask = () => {
    if (!selected) return null;
    const recovery = caps?.failureRecovery && selected.failure && (
      <FailureRecovery key={selected.failure.id} session={selected} org={org} disabled={busy || !!dirty}
        archive={caps.archive}
        resume={() => composer.current?.focus()}
        retry={caps.canReview && !readOnly && caps.actions?.includes('rerun') ? () => void perform('rerun') : undefined}
        notice={worktree === 'checking' ? 'Checking for local changes…' : issue?.[1]}
        change={async input => {
          if (!org) return;
          try {
            const next = await api.organization({ ...input, version: org.version });
            setOrg(prev => prev && prev.version > next.version ? prev : next);
          } finally { refreshNow(); }
        }}
      />
    );
    if (selected.chatOnly)
      return recovery || (selected.state === 'failed' && <p role="alert">{selected.message}</p>);
    return (
      <>
        {!selected.failure && (!review || selected.state !== 'review') &&
          !reportedStop &&
          (!active || currentActivity?.status !== 'running' || selected.state === 'stopping') && (
            <output className={'check-state ' + tone}>
              <CheckIcon /> {status} {active && selected.message && ' · ' + selected.message}
            </output>
          )}
        {selected.routine?.kind === 'checks' &&
          !selected.history?.length &&
          !active &&
          selected.state !== 'blocked' &&
          selected.message &&
          selected.message.replace(/\.$/, '') !== status && <p>{selected.message}</p>}
        {issue && !selected.failure && <p><output>{issue[1]}</output></p>}
        {!review && workingFolder && <div className="revision-tools">{workingFolder}</div>}
        {!review && <RelatedTasks api={api} org={org} key={selected.id} session={selected} open={pick} disabled={busy} />}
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
        {recovery}
        {reviewActions()}
      </>
    );
  };

  const activeComposer = () => {
    if (!active) return null;
    return (
      <>
        {selected?.queuedPrompt && (
          <output className="queued-followup">
            <small>
              <FiClock /> Up next · {selected.queuedModel ?? selected.model}
              {selected.queuedReasoningEffort && ' · ' + reasoningLabel(selected.queuedReasoningEffort)}
            </small>
            <span className="queued-text">{selected.queuedPrompt}</span>
            {selected.queuedAttachments?.map(item => <small key={item.id}>{item.name}</small>)}
          </output>
        )}
        <DraftFiles draft={media} busy={busy} />
        {!chatOnly && (!selected?.queuedPrompt || canSteer) && selected?.state === 'running' && selected.attempt && (
          <textarea
            ref={composer}
            aria-label="Follow-up"
            rows={1}
            placeholder={followUpHint()}
            maxLength={promptLimit}
            disabled={busy}
            value={prompt}
            onPaste={chatOnly ? undefined : media.paste}
            onChange={(e) => setPrompt(e.target.value)}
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
            {!chatOnly && selected?.state === 'running' && !selected.queuedPrompt &&
              <FilePicker draft={media} busy={busy} />}
            {stopLabel()}
            <ContextMeter usage={context} />
            {!chatOnly && speech.button}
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
            {!chatOnly && selected?.state === 'running' &&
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
    );
  };

  const idleComposer = () => {
    return (
      <>
        <DraftFiles draft={media} busy={busy} />
        <textarea
          ref={composer}
          onPaste={chatOnly ? undefined : media.paste}
          className={id && prompt.includes('\n') ? 'multiline' : undefined}
          value={prompt}
          disabled={busy || selected?.canContinue === false}
          rows={3}
          maxLength={promptLimit}
          placeholder={composerPlaceholder(chatOnly, target, id)}
          aria-label="Task description"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="composer-actions">
          <span className="turn-settings">
            {!chatOnly && <FilePicker draft={media} busy={busy} />}
            {!id && !chatOnly && (
              <DelegationPicker
                modes={caps?.delegationModes}
                editable={canEdit}
                shared={shared}
                workspace={agentWorkspace}
                local={!!destination?.local}
                setWorkspace={setWorkspace}
                value={delegation}
                change={value => {
                  setDelegation(value);
                  if (!value) setWorkspace(undefined);
                }}
                busy={busy || speech.inCall}
              />
            )}
            {!chatOnly && (!active || saved) && (canDebug || tools.length > 0 || saved) && (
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
                          setError('Unable to revoke permissions. Refresh and try again.');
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
            {!chatOnly && speech.button}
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
                selected?.canContinue === false || selected?.state === 'blocked'
              }
            >
              <FiArrowUp />
            </button>
          </span>
        </div>
      </>
    );
  };

  const editorPanel = () => {
    if (!(interactive && pane === 'Files' && selected)) return null;
    return (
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
                setAction('delete');
              }}
              merge={caps?.mergePreview && !local ? () => setMerging(true) : undefined}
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
                dismiss={() => setMerging(false)}
                saved={(session, updated) => {
                  accept(session);
                  setMerging(false);
                  refreshNow();
                  if (updated) edit(updated);
                  else {
                    if (modelFiles.current) modelFiles.close(modelFiles.current, true);
                    setError('Saved. Reopen the file to reload its contents.');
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
                setError('');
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
            working={setActionBusy}
          />
        )}
      </div>
    );
  };

  const workspacePanel = () => {
    if (!(pane && selected) || selected.chatOnly) return null;
    return (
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
          expand={setFull}
        />
        {speech.inCall && (stacked || full) && <div ref={speech.mount} className="call-slot" />}
        {workspaceOnly && workspaceError}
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
              setLocationHint({ path, line });
              decision.current = selected.version;
              setBody('');
              setAction('comment');
            }}
          />
        </div>
        {caps?.sideChat && (
          <div className="side-chat" key={'discussion-' + id} hidden={pane !== 'Side chat'}>
            <SideChat api={api} id={id} visible={pane === 'Side chat'} />
          </div>
        )}

        {pane === 'Checks' && (
          <CheckReports
            review={review}
            dismiss={() => inspect()}
            current={currentChecks}
            run={checksAvailable ? () => void perform('rerun') : undefined}
          />
        )}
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
        {editorPanel()}
        {pane === 'Browser' &&
          browserContent()}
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
            <section className="terminal-output" aria-label="Command output">
              <pre ref={scrollRegion}>{output}</pre>
            </section>
            <input
              aria-label="Command"
              placeholder="Enter a command"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
            <button type="submit" disabled={!ready || !command.trim()}>Run command</button>
          </form>
        )}
      </section>
    );
  };

  const reviewDialog = () => {
    if (!action || !selected) return null;
    return (
      <ReviewDecision
        api={api}
        selected={selected}
        version={decision.current}
        action={action}
        busy={busy}
        error={issue && ['commit', 'delete'].includes(action) ? issue[1] : error}
        body={body}
        note={setBody}
        close={() => setAction('')}
        submit={() => void perform(action)}
        draft={draft}
        locationHint={locationHint}
      />
    );
  };

  const conversationHistory = () => {
    return (
      <section
        className="scroll"
        ref={attachTranscript}
        onScroll={({ currentTarget }) => {
          const gap = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop;
          followingTurn.current = gap <= 32;
        }}
        aria-busy={pages.loading || (openingTask && !error)}
        aria-label={id ? 'Task conversation' : 'New task instructions'}
      >
        <article>
          {recoveryNotice && <p><output>{recoveryNotice}</output></p>}
          {!error && openingTask && <output className="task-loading">Opening task…</output>}
          {!error && !id && caps === undefined && <output className="task-loading">Loading workspace…</output>}
          {!id && !speech.inCall && caps && (
            <div className="intro">
              <img src={mark} alt="" />
              <h1>What are we building?</h1>
              <p>{chatOnly ? 'Start a conversation without file access. Choose a repository whenever you’re ready.' :
                'Choose an approved repository. Changes stay on a separate branch until you review them.'}</p>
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
              pulls={pulls}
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
                title={new Date(selected.compaction.at).toLocaleString()}><output>
                <FiRefreshCw aria-hidden="true" />
                {compactionStatus()}
              </output></small>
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
            {currentTask()}
          </div>
        </article>
      </section>
    );
  };

  const requests = () => {
    if (!selected) return null;
    return (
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
    );
  };

  const composerForm = () => {
    return (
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
          <small className="pairing-notice"><output>
            Pair again after{' '}
            {new Date(expiryWarning).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} to
            continue here. Tasks keep running.
          </output></small>
        )}
        {suggestion && !active && <button type="button" className="chat-suggestion"
          onClick={() => { setAttach({ id, target: suggestion.id }); setBranch(''); setOptions({}); }}>
          Choose {suggestion.name} · {suggestion.host}
        </button>}
        {chooseTarget && !active && (
          <div className="code-destination">
            <label>
              <span>Repository</span>
              <select
                aria-label="Repository"
                value={target}
                disabled={busy || speech.inCall}
                onChange={(e) => {
                  if (e.target.value === '@manage') {
                    setRepositoriesOpen(true);
                    return;
                  }
                  setAccess(undefined);
                  if (id) setAttach({ id, target: e.target.value });
                  else setSelectedTarget(e.target.value);
                  setBranch(''); setOptions({});
                  setWorkspace(undefined);
                  setDelegation(undefined);
                }}
              >
                {!target && (
                  <option value="" disabled>
                    {caps?.repositoryOptional ? 'Choose Chat or a repository' : 'Choose a repository'}
                  </option>
                )}
                {caps?.repositoryOptional && <option value="@chat" disabled={!!media.files.length}>Chat · No repository</option>}
                {caps?.targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {caps.targets.some((other) => other.id !== t.id && other.name === t.name)
                      ? ' · ' + t.branch + ' · ' + t.host
                      : ''}
                  </option>
                ))}
                {caps?.managedRepositories && <option value="@manage">Manage GitHub repositories…</option>}
              </select>
            </label>
            {destination && (
              <output className="code-host">
                <FiGitBranch aria-hidden="true" />
                <span>
                  Base <b>{options.baseBranch ?? destination.branch}</b>
                </span>
                <span>
                  {accessPrefix(options.accessMode)}Runs on{' '}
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
              </output>
            )}
            {destination && caps?.customBranches && (
              <TaskBranchField key={destination.id} setup={{ target: destination, targets: caps.targets, options, api,
                renderCheckout: inspecting ? checkoutRenderer(api, destination.id, options.baseBranch, inspection) : undefined,
                integrations: integrations && integrations + '/integrations/github',
                change: next => {
                  inspection.applyPreview();
                  setOptions(next);
                  if (next.accessMode === 'read') { setWorkspace(undefined); setDelegation(undefined); setAccess(undefined); }
                } }} base={destination.branch} value={branch} onChange={setBranch} disabled={busy || speech.inCall} />
            )}
          </div>
        )}
        {inspecting && <LocalStatus status={inspection} showDetails={!caps?.customBranches} />}
        {active ? activeComposer() : idleComposer()}
      </form>
    );
  };

  return (
    <SpeechContext.Provider value={speech.sound}>
      {speech.modal}
      {repositoriesOpen && caps?.managedRepositories && (
        <GithubRepositories api={api} integrations={integrations && integrations + '/integrations/github'}
          close={() => setRepositoriesOpen(false)}
          refresh={value => {
            setCaps(value);
            if (target !== '@chat' && !value.targets.some(item => item.id === target)) {
              setBranch(''); setOptions({}); setAccess(undefined); setAttach(undefined);
              setWorkspace(undefined);
              setDelegation(undefined);
              // Never redirect a draft when its repository disappears.
              setSelectedTarget(!id && !prompt && !media.files.length && !value.targets.length && value.repositoryOptional
                ? '@chat' : '');
            }
            refreshNow();
          }}
        />
      )}
      {caps?.projects && linked && (
        <Suspense fallback={<output>Opening linked tasks…</output>}>
          <LinkedTasks
            api={api}
            caps={caps}
            rows={rows}
            current={id}
            close={() => setLinked(false)}
            open={(next) => {
              setLinked(false);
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
          onClose={() => setRoutines(false)}
          onStarted={(row) => {
            setRoutines(false);
            pick(row.id);
            refreshOrder();
            refreshNow();
          }}
        />
      )}
      {navigationPanel()}
      <main ref={conversation} inert={conversationCovered} hidden={workspaceOnly && full}>
        <header>
          <button
            ref={navButton}
            hidden={side}
            className="icon"
            title="Show sidebar"
            onClick={() => setSide(true)}
          >
            <FiSidebar />
          </button>
          <strong>{headerTask?.repository ?? (id ? 'Task' : 'New task')}</strong>
          <small className="crumb" title={headerTask?.branch}>
            {displayBranch(headerTask?.branch)}
          </small>
          {headerTask?.host && (
            <small className="crumb" title={headerTask.host}>
              {accessPrefix(headerTask.accessMode)}{headerTask.host}
            </small>
          )}
          <button
            className="icon header-refresh"
            title="Refresh"
            onClick={() => {
              setError('');
              refreshOrder();
              refreshNow();
            }}
          >
            <FiRefreshCw />
          </button>
          {selected && nativeCodeLink(selected.id) && (
            <a className="icon" title="Open in app" aria-label="Open in app"
              href={nativeCodeLink(selected.id)}><FiSmartphone /></a>
          )}
          {selected && !selected.chatOnly && (
            <button
              className="icon"
              title="Toggle review"
              ref={workspaceButton}
              aria-expanded={!!pane}
              onClick={toggleWorkspace}
            >
              <FiColumns />
            </button>
          )}
        </header>
        {!workspaceOnly && workspaceError}
        {speech.inline}
        {conversationHistory()}
        {requests()}
        {caps && !openingTask && composerForm()}
      </main>
      {pane && selected && !selected.chatOnly && !full && <Divider inert={drawerOpen} />}
      {workspacePanel()}
      {reviewDialog()}
    </SpeechContext.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<Access Studio={Studio} />);
