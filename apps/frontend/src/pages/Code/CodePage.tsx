import { CodeHistory } from './conversation/CodeHistory';
import type { CodeDraft, CodeInput, CodeRequest } from './conversation/codeDraft';
import { CodeMonitor } from './automation/CodeMonitor';
import {
  Routines,
  Checks,
  ContextMeter,
  TaskRequests,
  TaskBranchField,
  GithubRepositories,
  occurrenceKeys,
  useCodeReasoning,
  ModelPicker,
} from '@gaia-framework/code-preview-client/react';
import { AuthorizeCode } from './access/AuthorizeCode';
import { taskState } from './navigation/taskState';
import { sessionBranch, Sessions } from './navigation/Sessions';
import { passedOnRetry } from '@gaia-framework/code-preview-client/attention';
import { nativeCodeLink, taskDestination } from '@gaia-framework/code-preview-client';
import { codeLink } from './conversation/handoff';
import { env } from '../../config/env';
import { ReviewDiff } from './review/ReviewDiff';
import { PairCode } from './access/PairCode';
import { ReviewActions, SessionRecovery } from './review/ReviewActions';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CodeCapabilities,
  CodeClient,
  CodeRoutine,
  CodeSession,
  CodeSummary,
  Organization,
} from '@gaia-framework/code-preview-client';
import { Button, Form, Alert } from 'react-bootstrap';
import {
  FiArrowUp,
  FiClock,
  FiCode,
  FiExternalLink,
  FiGitBranch,
  FiGithub,
  FiList,
  FiLock,
  FiPlay,
  FiPlus,
  FiRefreshCw,
  FiSquare,
} from 'react-icons/fi';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useCodeAccess } from './access/useCodeCapabilities';
import './CodePage.css';
import './navigation/TaskWorkspace.css';

export default function CodePage() {
  const { currentUser } = useAuth();
  const { codeService } = useServices();
  const { theme } = useTheme();
  const { caps, loading, failed, message, retry } = useCodeAccess();
  const unavailable = failed
    ? 'Couldn’t reach GAIA Code. Retrying…'
    : (message ?? 'Code sessions are unavailable for this account.');
  return (
    <main className="workspace-page-scroll code-page" data-bs-theme={theme}>
      <div className="workspace-page-body">
        {(!caps || !currentUser || !codeService) && <WorkspacePageHeader title="Code" icon={<FiCode />} />}
        {caps?.canPair && codeService && currentUser && (
          <AuthorizeCode key={'authorization:' + currentUser.id} api={codeService} />
        )}
        {caps && codeService && currentUser ? (
          <SessionManager
            initial={new URLSearchParams(window.location.search).get('session') ?? undefined}
            key={currentUser.id}
            api={codeService}
            caps={caps}
          />
        ) : (
          <>
            <p>
              <output>{loading ? 'Checking repository access…' : unavailable}</output>
            </p>
            {!loading && env.CODE_PREVIEW && (
              <Button variant="outline-secondary" onClick={retry}>
                Check again
              </Button>
            )}
          </>
        )}
      </div>
    </main>
  );
}

function active(state: string) {
  return ['running', 'queued', 'stopping'].includes(state);
}

function compactionLabel(state: string) {
  if (state === 'compacting') return 'Compacting context…';
  return state === 'compacted' ? 'Context automatically compacted' : 'Context compaction was interrupted';
}

function SessionDetails({
  selected,
  api,
  caps,
  origin,
  onUpdate,
}: Readonly<{
  selected: CodeSession;
  api: CodeClient;
  caps: CodeCapabilities;
  origin?: string;
  onUpdate: (value?: CodeSession) => void;
}>) {
  const link = codeLink(env.CODE_ORIGIN || caps.webOrigin || '', selected.id);
  const nativeLink = nativeCodeLink(selected.id);
  const commentKey = occurrenceKeys();
  const checkKey = occurrenceKeys();
  return (
    <>
      <div className="d-flex align-items-start flex-wrap gap-2 mb-2 code-details-heading">
        <h2 className="h5 flex-grow-1 m-0">{selected.title}</h2>
        <div className="code-open-links">
        {nativeLink && (
          <a className="btn btn-sm btn-outline-secondary" href={nativeLink}
            title="Open with the installed GAIA Code app">Open in app</a>
        )}
        {link && (
          <a
            className="btn btn-sm btn-outline-secondary"
            href={link}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in GAIA Code <FiExternalLink aria-hidden="true" />
          </a>
        )}
        </div>
      </div>
      <div className="code-metadata">
        <output className="code-state" data-state={selected.state}>
          {taskState(selected)}
          {!selected.history?.length && ' · ' + selected.model}
        </output>
        <span>{selected.repository}</span>
        {selected.branch && <span className="session-location" title={selected.branch}>
          <FiGitBranch aria-hidden="true" /> {sessionBranch(selected.branch)}
        </span>}
        <span>{selected.host}</span>
        {selected.accessMode === 'read' && <span>Read-only</span>}
        {selected.accessMode === 'full' && <span>Full access</span>}
      </div>
      {selected.compaction &&
        !selected.history?.some((turn) =>
          turn.activity?.entries.some(
            (entry) => entry.kind === 'compaction' && entry.at === selected.compaction?.at,
          ),
        ) && (
          <output className="small text-body-secondary">{compactionLabel(selected.compaction.state)}</output>
        )}
      <TaskRequests
        key={'requests:' + selected.id}
        id={selected.id}
        api={api}
        approval={caps.toolApprovals ? selected.approval : undefined}
        question={caps.questions ? selected.question : undefined}
        refresh={() => onUpdate()}
      />
      {caps.ci && selected.github && selected.pushed &&
        !(selected.githubActions && selected.review && selected.state === 'review') && (
        <Checks key={'checks:' + selected.id + ':' + selected.pushed} api={api} session={selected} />
      )}
      {!origin && caps.statusTools && caps.ci && selected.github && selected.pushed && (
        <CodeMonitor
          caps={caps}
          key={'monitor:' + selected.id + ':' + selected.pushed}
          source={{ sessionId: selected.id, publishedSha: selected.pushed }}
        />
      )}
      <CodeHistory key={'history:' + selected.id} selected={selected} api={api} />
      {selected.message &&
        selected.message !== selected.history?.at(-1)?.summary &&
        selected.history?.at(-1)?.activity?.status !== 'running' && <p>{selected.message}</p>}
      {selected.queuedPrompt && (
        <Alert variant="info">
          Up next · {selected.queuedModel ?? selected.model} · {selected.queuedPrompt}
        </Alert>
      )}
      {selected.checkConfigured === false && !selected.chatOnly && <p>No check configured.</p>}
      {selected.review && (
        <>
          <ReviewDiff
            key={selected.id + ':' + selected.version}
            session={selected}
            api={api}
            enabled={caps.reviewScopes}
          />
          {selected.comments?.map((c) => (
            <blockquote
              key={commentKey([c.revision, c.path, c.line, c.body].join(':'))}
              className="border-start ps-3"
            >
              <strong>
                {c.path}
                {c.line ? ' · Line ' + c.line : ''}
              </strong>
              <p>{c.body}</p>
              <small>
                {c.revision === selected.review?.revision ? 'Current revision' : 'Earlier revision'}
              </small>
            </blockquote>
          ))}
          {selected.review.checks.map((check) => (
            <details className="code-check-result" key={checkKey(check.name)}>
              <summary>
                {check.name} · {passedOnRetry(selected) ? 'passed on retry' : check.status}
              </summary>
              <pre>{check.output}</pre>
            </details>
          ))}
        </>
      )}
      <ReviewActions
        key={'review:' + selected.id}
        api={api}
        caps={caps}
        session={selected}
        onUpdate={onUpdate}
      />
    </>
  );
}

function useTurnOptions(caps: CodeCapabilities, selected?: CodeSession, selection?: string, model?: string) {
  const [choice, setChoice] = useState<{ id: string; model: string }>();
  const override =
    selected && caps.turnModels && choice?.id === selected.id && caps.models?.includes(choice.model)
      ? choice.model
      : undefined;
  const turnModel = override ?? selected?.model ?? model ?? caps.models?.[0] ?? '';
  const reasoning = useCodeReasoning(caps, turnModel, selected);
  const settings = reasoning.requested === undefined ? {} : { reasoningEffort: reasoning.requested };
  const lastTurn = selected?.history?.at(-1);
  const usage = turnModel === (lastTurn?.model ?? selected?.model) ? lastTurn?.activity?.context : undefined;
  const showModel = (!selection || (selected && caps.turnModels)) && (caps.models?.length ?? 0) > 1;
  return { override, settings, usage, showModel, turnModel, reasoning, setChoice };
}

function TargetField({
  caps,
  baseBranch,
  target,
  busy,
  setTarget,
}: Readonly<{
  caps: CodeCapabilities;
  baseBranch?: string;
  target: string;
  busy: boolean;
  setTarget: (id: string) => void;
}>) {
  const destination = caps.targets.find((item) => item.id === target);
  return (
    <div className="code-target-field">
      <Form.Label htmlFor="code-target" className="mb-0">
        Repository and host
      </Form.Label>
      <Form.Select
        id="code-target"
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        disabled={busy}
        aria-label="Repository"
        title={destination ? [destination.name, destination.host, destination.branch].join(' · ') : undefined}
        aria-describedby={destination ? 'code-destination' : undefined}
      >
        {!target && (
          <option value="" disabled>
            Choose a repository and host
          </option>
        )}
        {caps.repositoryOptional && <option value="@chat">Chat · No repository</option>}
        {caps.targets.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name} · {item.host}
            {caps.targets.some(
              (other) => other.id !== item.id && other.host === item.host && other.name === item.name,
            )
              ? ' / ' + item.branch
              : ''}
          </option>
        ))}
      </Form.Select>
      {destination && (
        <output id="code-destination" className="code-destination">
          <span className="code-destination-host">Runs on <strong>{destination.host}</strong></span>
          <FiGitBranch aria-hidden="true" /> Base branch <strong>{baseBranch ?? destination.branch}</strong>
        </output>
      )}
    </div>
  );
}

function TaskInput({
  draft,
  singleForm,
  selection,
  queueable,
  busy,
  prompt,
  setPrompt,
}: Readonly<{
  draft: boolean;
  singleForm: boolean;
  selection?: string;
  queueable: boolean;
  busy: boolean;
  prompt: string;
  setPrompt: (text: string) => void;
}>) {
  const rows = singleForm ? 7 : 3;
  const placeholder = selection
    ? 'Ask for another change or a check…'
    : 'Describe what you want to change, investigate or test…';
  return (
    <>
      <Form.Label htmlFor="code-request" className="mb-0">
        {selection ? 'Follow-up' : 'Task'}
      </Form.Label>
      <Form.Control
        as="textarea"
        rows={draft ? 8 : rows}
        placeholder={queueable ? 'Queue a follow-up…' : placeholder}
        id="code-request"
        value={prompt}
        disabled={busy}
        onChange={(e) => setPrompt(e.target.value)}
        maxLength={4000}
      />
    </>
  );
}

function SubmitTask({
  selection,
  queueable,
  origin,
  disabled,
}: Readonly<{
  selection?: string;
  queueable: boolean;
  origin?: string;
  disabled: boolean;
}>) {
  const followUp = selection && !queueable;
  return (
    <Button
      type="submit"
      className={followUp ? 'code-round-action' : undefined}
      title={followUp ? 'Send follow-up' : undefined}
      disabled={disabled}
    >
      {origin && !selection && <FiPlay aria-hidden="true" />}
      {queueable && 'Queue follow-up'}
      {followUp && (
        <>
          <FiArrowUp aria-hidden="true" />
          <span className="visually-hidden">Send follow-up</span>
        </>
      )}
      {!selection && 'Start task'}
    </Button>
  );
}

function startingTarget(caps: CodeCapabilities, input?: CodeInput, draft?: CodeDraft) {
  if (!input) return caps.targets[0]?.id ?? '';
  if (caps.repositoryOptional && input.targetId === '@chat' && !draft) return '@chat';
  return caps.targets.find(item => item.id === input.targetId)?.id ?? '';
}

function useTaskInputs(caps: CodeCapabilities, draft?: CodeDraft, initial?: string, manual?: CodeInput) {
  const input = draft ?? (initial ? undefined : manual);
  const [prompt, setPrompt] = useState(input?.task ?? '');
  const [model, setModel] = useState(
    input?.model && caps.models?.includes(input.model) ? input.model : caps.model,
  );
  const [target, setTarget] = useState(() => startingTarget(caps, input, draft));
  return { prompt, setPrompt, model, setModel, target, setTarget };
}

function taskAvailability(
  caps: CodeCapabilities,
  target: string,
  selection?: string,
  selected?: CodeSession,
) {
  const queueable = !selected?.chatOnly && selected?.state === 'running' && !!selected.attempt && !selected.queuedPrompt;
  const canContinue = queueable || !!(selected && selected.canContinue !== false &&
    ['review', 'failed', 'stopped'].includes(selected.state));
  const canSend = selection ? canContinue : caps.canCreate && !!target;
  const canStop = !!selected && ['queued', 'running'].includes(selected.state);
  return { queueable, canContinue, canSend, canStop };
}

function runningSessionId(selected?: CodeSession) {
  return selected?.state === 'running' && selected.attempt ? selected.id : undefined;
}

function sessionDestination(
  caps: CodeCapabilities, selected: CodeSession | undefined, selection: string | undefined,
  input: { target: string; attachment?: { id: string; target: string }; branch: string; origin?: string; draft?: CodeDraft },
) {
  const allowChat = caps.repositoryOptional && !input.origin && !input.draft;
  const start = allowChat && !input.target && !caps.targets.length ? '@chat' : input.target;
  const { target, suggestion, branchName, chooseTarget } =
    taskDestination(caps, selected, selection, start, input.attachment, input.branch);
  return {
    destination: target, suggestion, branchName, chooseTarget,
    targetCapabilities: allowChat ? caps : { ...caps, repositoryOptional: false },
  };
}

function selectedSession(detail?: CodeSession, selection?: string) {
  return selection && detail?.id === selection ? detail : undefined;
}

function loadedTasks(rows: CodeSummary[], current?: CodeSession, origin?: string) {
  const summaries = rows.map(row =>
    row.id === current?.id && row.version < current.version ? { ...current, origin: row.origin } : row,
  );
  return origin ? summaries.filter(item => item.origin === origin) : summaries;
}

function updateSnapshot(previous: Organization | undefined, next: Organization) {
  return previous && previous.version > next.version ? previous : next;
}

function selectedCapabilities(initial: CodeCapabilities, update?: {previous: CodeCapabilities; next: CodeCapabilities}) {
  return update?.previous === initial ? update.next : initial;
}

export function SessionManager({
  api,
  caps: initialCapabilities,
  initial,
  origin,
  draft,
  onSubmitted,
  onDraftChange,
  manual,
  onManualChange,
  request,
  onSelection,
}: Readonly<{
  api: CodeClient;
  caps: CodeCapabilities;
  initial?: string;
  origin?: string;
  draft?: CodeDraft;
  onSubmitted?: (id: string) => void;
  onDraftChange?: (value: CodeDraft) => void;
  manual?: CodeInput;
  onManualChange?: (value?: CodeInput) => void;
  request?: { current: CodeRequest | null };
  onSelection?: (id?: string) => void;
}>) {
  const [repositoriesOpen, setRepositoriesOpen] = useState(false);
  const [updated, setUpdated] = useState<{ previous: CodeCapabilities; next: CodeCapabilities }>();
  const caps = selectedCapabilities(initialCapabilities, updated);
  const [tasksOpen, setTasksOpen] = useState(false);
  // Keep drafts out of persistent storage and scoped to the mounted account.
  const drafts = useRef(new Map<string | undefined, string>());
  const [routines, setRoutines] = useState(false);
  const [org, setOrg] = useState<Organization>();
  const [orgError, setOrgError] = useState(false);
  async function changeOrg(input: Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>) {
    if (!org) return;
    try {
      const next = await api.organization({ ...input, version: org.version });
      setOrg(previous => updateSnapshot(previous, next));
    } finally { setReload(n => n + 1); }
  }
  const [list, setList] = useState<CodeSummary[]>([]);
  const [selection, setSelection] = useState<string | undefined>(initial);
  const [detail, setDetail] = useState<CodeSession>();
  const [pendingDraft, setPendingDraft] = useState(draft);
  const [workspace, setWorkspace] = useState<{ accessMode?: 'workspace' | 'read' | 'full'; baseBranch?: string; additionalTargetIds?: string[] }>(origin ? { additionalTargetIds: [] } : {});
  const [branch, setBranch] = useState('');
  const { prompt, setPrompt, model, setModel, target, setTarget } = useTaskInputs(
    caps,
    draft,
    initial,
    manual,
  );
  // Preserve edits while the sheet is closed without putting source text in browser storage.
  useEffect(() => {
    if (pendingDraft) onDraftChange?.({ id: pendingDraft.id, task: prompt, targetId: target, model });
    else if (!selection) onManualChange?.(prompt ? { task: prompt, targetId: target, model } : undefined);
  }, [pendingDraft, prompt, target, model, onDraftChange, selection, onManualChange]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [connection, setConnection] = useState('');
  const standaloneRequest = useRef<CodeRequest | null>(null);
  const operation = request ?? standaloneRequest;
  const sending = useRef(false);
  const latest = useRef<CodeSession | undefined>(undefined);
  const receive = useCallback((value: CodeSession) => {
    const previous = latest.current;
    if (previous?.id === value.id && previous.version > value.version) return previous;
    latest.current = value;
    setDetail(value);
    return value;
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let backoff = 3000;
    function updateGroups(organization?: Organization) {
      setOrgError(!!caps.projects && !organization);
      if (organization) setOrg(prev => updateSnapshot(prev, organization));
      else if (!caps.projects) setOrg(undefined);
    }
    async function refresh() {
      try {
        const [rows, organization] = await Promise.all([
          api.list({ signal }, origin),
          caps.projects ? api.organization().catch(cause => {
            if ([401, 403].includes(cause?.status)) throw cause;
            return undefined;
          }) : undefined,
        ]);
        if (signal.aborted) return;
        const found = selection ? await api.get(selection, { signal }) : undefined;
        if (signal.aborted) return;
        backoff = 3000;
        setConnection('');
        const current = found && receive(found);
        const summaries = loadedTasks(rows, current, origin);
        updateGroups(organization);
        setList(summaries);
        const isRunning = summaries.some((item) => active(item.state)) || (current && active(current.state));
        timer = window.setTimeout(
          () => {
            if (!document.hidden) void refresh();
          },
          isRunning ? 3000 : 12000,
        );
      } catch (error) {
        if (signal.aborted) return;
        setOrg(undefined);
        setList([]);
        latest.current = undefined;
        setDetail(undefined);
        const status = (error as { status?: number } | null)?.status;
        if (status && status < 500 && ![408, 429].includes(status)) {
          setConnection('Session unavailable. Check access or choose another task.');
          return;
        }
        setConnection('Connection interrupted. Retrying automatically…');
        timer = window.setTimeout(() => {
          if (!document.hidden) void refresh();
        }, backoff);
        backoff = Math.min(30000, backoff * 2);
      }
    }
    const reconnect = () => {
      if (!document.hidden) setReload((n) => n + 1);
    };
    document.addEventListener('visibilitychange', reconnect);
    window.addEventListener('online', reconnect);
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', reconnect);
      window.removeEventListener('online', reconnect);
    };
  }, [selection, api, receive, reload, origin, caps.projects]);

  function select(id?: string) {
    setTasksOpen(false);
    if (id === selection) return;
    setAttachment(undefined);
    setBranch('');
    setWorkspace(origin ? { additionalTargetIds: [] } : {});
    if (prompt && !origin) drafts.current.set(selection, prompt);
    else drafts.current.delete(selection);
    latest.current = undefined;
    setDetail(undefined);
    setChoice(undefined);
    setSelection(id);
    onSelection?.(id);
    onManualChange?.();
    setPendingDraft(undefined);
    setPrompt(drafts.current.get(id) ?? '');
    drafts.current.delete(id);
    setNotice('');
    operation.current = null;
  }
  const selected = selectedSession(detail, connection ? undefined : selection);
  const watching = runningSessionId(selected);
  useEffect(() => {
    if (!watching) return;
    const controller = new AbortController();
    void api.watch(watching, controller.signal, receive).catch(() => {
      /* snapshot polling continues */
    });
    return () => controller.abort();
  }, [api, watching, receive]);
  useEffect(() => {
    if (origin || location.pathname !== '/code') return;
    const url = new URL(location.href);
    if (selection) url.searchParams.set('session', selection);
    else url.searchParams.delete('session');
    history.replaceState(history.state, '', url);
  }, [origin, selection]);
  const { override, settings, usage, showModel, turnModel, reasoning, setChoice } = useTurnOptions(
    caps,
    selected,
    selection,
    model,
  );
  const singleForm =
    !!pendingDraft || !!(origin && caps.canCreate && !list.length && !selection && !connection);


  const [attachment, setAttachment] = useState<{ id: string; target: string }>();
  const { destination, suggestion, branchName, chooseTarget, targetCapabilities } =
    sessionDestination(caps, selected, selection, { target, attachment, branch, origin, draft: pendingDraft });

  function chooseRepository(next: string) {
    if (selected) setAttachment({ id: selected.id, target: next });
    else setTarget(next);
    setBranch('');
    setWorkspace(origin ? { additionalTargetIds: [] } : {});
  }

  const { queueable, canContinue, canSend, canStop } = taskAvailability(caps, destination, selection, selected);

  function dispatch(requestId: string, stop: boolean) {
    const text = prompt.trim();
    if (!selected && destination === '@chat')
      return api.create({ requestId, chatOnly: true, model, ...settings, prompt: text });
    if (!selected)
      return api.create({ requestId, targetId: target, branchName, ...workspace, model, ...settings, prompt: text, origin });
    const { id, version, attempt } = selected;
    if (stop) return api.stop(id, { requestId, version, attempt });
    const turn = { requestId, version, model: override, ...settings, prompt: text };
    if (selected.chatOnly && destination !== '@chat')
      return api.turn(id, { ...turn, targetId: destination, branchName, ...workspace });
    if (queueable && attempt) return api.queue(id, { ...turn, attempt });
    const githubHead = selected.state === 'review' && selected.github &&
      selected.pushed === selected.commitSha && !selected.mergedSha ? selected.pushed : undefined;
    return api.turn(id, githubHead ? { ...turn, githubHead } : turn);
  }

  function requestFor(stop: boolean) {
    const key = JSON.stringify([
      selection,
      selected?.version,
      destination,
      branchName, workspace,
      model,
      override,
      settings,
      prompt,
      stop,
    ]);
    if (operation.current?.key !== key) {
      const requestId = pendingDraft && !selection ? 'draft-' + pendingDraft.id : crypto.randomUUID();
      operation.current = { key, requestId };
    }
    return operation.current.requestId;
  }

  async function submit(stop = false) {
    if (sending.current || (stop ? !canStop : !canSend || !prompt.trim())) return;
    const requestId = requestFor(stop);
    sending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const value = await dispatch(requestId, stop);
      setBranch(''); setWorkspace(origin ? { additionalTargetIds: [] } : {});
      setAttachment(undefined);
      setChoice(undefined);
      if (pendingDraft && !selected) {
        onSubmitted?.(pendingDraft.id);
        setPendingDraft(undefined);
      }
      setTasksOpen(false);
      setSelection(value.id);
      onSelection?.(value.id);
      if (!selected && !pendingDraft) onManualChange?.();
      receive(value);
      if (!stop) setPrompt('');
      operation.current = null;
    } catch (error) {
      setNotice(
        stop && error instanceof Error
          ? error.message
          : 'Could not confirm the request. Check the latest status before retrying.',
      );
    } finally {
      sending.current = false;
      setBusy(false);
      setReload((n) => n + 1);
    }
  }
  const renderMonitor = useCallback(
    (routine: CodeRoutine) => (
      <CodeMonitor
        caps={caps}
        key={routine.id + routine.revision}
        source={{ routineId: routine.id, revision: routine.revision }}
      />
    ),
    [caps],
  );

  return (
    <>
      {!origin && (
        <WorkspacePageHeader
          title="Code"
          icon={<FiCode />}
          description="Start tasks, review changes and manage connected devices."
        >
          {caps.managedRepositories && (
            <Button variant="outline-secondary" disabled={busy} onClick={() => setRepositoriesOpen(true)}>
              <FiGithub aria-hidden="true" /> Repositories
            </Button>
          )}
          {caps.routines && (
            <Button
              variant="outline-secondary"
              disabled={busy || !!prompt.trim()}
              onClick={() => setRoutines(true)}
            >
              <FiClock aria-hidden="true" /> Routines
            </Button>
          )}
          {caps.canPair && <PairCode api={api} computers={caps.pairingComputers} />}
        </WorkspacePageHeader>
      )}
      {connection && (
        <Alert role="status" variant="warning">
          {connection}
        </Alert>
      )}
      {notice && <Alert variant="warning">{notice}</Alert>}
      {repositoriesOpen && caps.managedRepositories && (
        <GithubRepositories api={api} integrations="/integrations/github" close={() => setRepositoriesOpen(false)}
          refresh={next => {
            if (destination !== '@chat' && !next.targets.some(item => item.id === destination)) {
              setAttachment(undefined); setBranch(''); setWorkspace(origin ? { additionalTargetIds: [] } : {}); setTarget('');
            }
            setUpdated({ previous: initialCapabilities, next });
            if (selected && !selected.chatOnly && !next.targets.some(item => item.id === selected.targetId)) select();
          }}/>
      )}
      {caps.routines && routines && (
        <Routines
          api={api}
          integrations={origin ? undefined : renderMonitor}
          capabilities={caps}
          onClose={() => setRoutines(false)}
          onStarted={(row) => {
            setRoutines(false);
            select(row.id);
            receive(row);
            setReload((n) => n + 1);
          }}
        />
      )}
      <div className={singleForm ? 'code-grid code-draft' : 'code-grid'}>
        {!singleForm && (
          <div className="code-navigation" data-open={tasksOpen}>
            <div className="code-toolbar gaia-themed-actions">
              <h2>Tasks</h2>
              <Button
                className="code-mobile-tasks"
                variant="outline-secondary"
                aria-expanded={tasksOpen}
                onClick={() => setTasksOpen(!tasksOpen)}
              >
                <FiList aria-hidden="true" /> Tasks
              </Button>
              <Button
                disabled={busy}
                className="code-refresh"
                variant="outline-secondary"
                title="Refresh"
                aria-label="Refresh"
                onClick={() => {
                  setNotice('');
                  setReload((n) => n + 1);
                }}
              >
                <FiRefreshCw aria-hidden="true" />
              </Button>
              {caps.canCreate && (!origin || selection) && (
                <Button disabled={busy} onClick={() => select()}>
                  <FiPlus aria-hidden="true" /> New task
                </Button>
              )}
            </div>
            <div className="code-task-browser">
              {orgError && <p role="alert">Couldn’t refresh task groups. <button onClick={() => setReload(n => n + 1)}>Retry</button></p>}
              {(!caps.projects || org) && <Sessions list={list} org={org} selection={selection} busy={busy} select={select}
                change={changeOrg} caps={caps} />}
            </div>
          </div>
        )}
        <section aria-label="Task details" className="code-workspace">
          {!selection && caps.canCreate && !origin && <h2>New task</h2>}
          {selection && !selected && !connection && <output>Loading task…</output>}
          {selected && (
            <>
              <SessionDetails
                api={api}
                selected={selected}
                caps={caps}
                origin={origin}
                onUpdate={(value) => {
                  if (value) receive(value);
                  setReload((n) => n + 1);
                }}
              />
              {caps.failureRecovery && selected.failure && (
                <SessionRecovery key={selected.failure.id} session={selected} org={org} disabled={busy}
                  caps={caps} api={api} change={changeOrg} onUpdate={value => {
                    if (value) receive(value);
                    setReload(n => n + 1);
                  }}
                />
              )}
              {canStop && (
                <Button
                  className="mt-3 code-round-action"
                  variant="danger"
                  title="Stop task"
                  disabled={busy}
                  onClick={() => void submit(true)}
                >
                  <FiSquare fill="currentColor" aria-hidden="true" />
                  <span className="visually-hidden">Stop task</span>
                </Button>
              )}
            </>
          )}
          {!selection && !caps.canCreate && <p>Choose a task to see its changes and checks.</p>}
          {(selection ? canContinue : caps.canCreate) && (
            <Form
              className="code-task-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {origin && !selection && (
                <p className="code-task-intro text-body-secondary">
                  {pendingDraft ? 'Review the instructions before starting. ' : ''}
                  {destination === '@chat' ? 'Chat without file access. Choose a repository when you’re ready to work.' :
                    'GAIA works in a separate checkout. GitHub actions depend on repository permissions.'}
                </p>
              )}
              {chooseTarget && (
                <div className="code-target-fields">
                  {suggestion && <Button size="sm" variant="outline-secondary" disabled={busy}
                    onClick={() => chooseRepository(suggestion.id)}>
                    Choose {suggestion.name} · {suggestion.host}
                  </Button>}
                  <TargetField caps={targetCapabilities} baseBranch={workspace.baseBranch}
                    target={destination} busy={busy} setTarget={chooseRepository} />
                  {destination && destination !== '@chat' && caps.customBranches && (
                    <TaskBranchField
                      key={destination}
                      setup={{ target: caps.targets.find(entry => entry.id === destination)!, targets: caps.targets,
                        options: workspace, change: setWorkspace, integrations: '/integrations/github' }}
                      base={caps.targets.find((entry) => entry.id === destination)?.branch ?? ''}
                      value={branch}
                      onChange={setBranch}
                      disabled={busy}
                    />
                  )}
                </div>
              )}
              {!selection && workspace.accessMode === 'read' && (
                <div className="code-metadata">Read-only</div>
              )}
              <div className="code-composer">
                <TaskInput
                  draft={!!pendingDraft}
                  singleForm={singleForm}
                  selection={selection}
                  queueable={queueable}
                  busy={busy}
                  prompt={prompt}
                  setPrompt={setPrompt}
                />
                <div className="code-submit gaia-themed-actions">
                  {(showModel || reasoning.available) && (
                    <div className="code-turn-options">
                      <ModelPicker
                        models={showModel && caps.models ? caps.models : [turnModel]}
                        model={turnModel}
                        disabled={busy}
                        reasoning={reasoning}
                        onModel={(value) =>
                          selected ? setChoice({ id: selected.id, model: value }) : setModel(value)
                        }
                      />
                    </div>
                  )}
                  <ContextMeter usage={usage} />
                  {origin && !selection && (
                    <span className="code-privacy text-body-secondary">
                      <FiLock aria-hidden="true" />
                      Only task instructions are shared from this chat.
                    </span>
                  )}
                  <SubmitTask
                    selection={selection}
                    queueable={queueable}
                    origin={origin}
                    disabled={busy || !prompt.trim() || !canSend}
                  />
                </div>
              </div>
            </Form>
          )}
        </section>
      </div>
    </>
  );
}
