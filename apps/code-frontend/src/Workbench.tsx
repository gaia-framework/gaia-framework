import { TabDraft } from './components/TabDraft';
import { RebaseDialog } from './components/RebaseDialog';
import { verification, failuresFirst } from './verification';
import { MergeDialog } from './components/MergeDialog';
import { Extensions } from './components/Extensions';
import { type InterruptedDraft, type TaskRequest, prepareTask, submitTask } from './drafts';
import { useFilePage } from './components/useFilePage';
import { Routines, Checks } from '@gaia-framework/code-preview-client/react';
import { LinkedTasks } from './components/LinkedTasks';
import { FiClock, FiGitMerge } from 'react-icons/fi';
import {
  worktreeIssue,
  LocalStatus,
  useInspection,
  useWorktreeState,
  WorkingFolder,
} from './components/LocalCheckout';
import { Access } from './pages/Access';
import { ReviewDecision } from './components/ReviewDecision';
import { FileBrowser } from './components/FileBrowser';
import { useBuffers, FileTabs } from './components/Buffers';
import { Divider } from './components/Divider';
import { Shell } from './Shell';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  parseDiff,
  CodeClient,
  type CodeCapabilities,
  type CodeSession,
  type CodeSummary,
} from '@gaia-framework/code-preview-client';
import {
  FiArrowUp,
  FiCheckCircle,
  FiColumns,
  FiFileText,
  FiXCircle,
  FiAlertCircle,
  FiLogOut,
  FiMoon,
  FiPlay,
  FiPlus,
  FiRefreshCw,
  FiSave,
  FiSearch,
  FiSidebar,
  FiSun,
  FiTerminal,
} from 'react-icons/fi';
import './style.css';
import './workspace.css';

const Editor = lazy(() => import('./components/Editor'));
const mark = new URL('./gaia.svg', import.meta.url).href;
import './review.css';
import { Stats, Changes } from './components/Changes';
import { Navigation } from './components/Navigation';
import { Tabs, SideChat, type Pane } from './components/Panels';

const waiting = (s?: CodeSummary) => s && ['running', 'queued', 'stopping'].includes(s.state);
const requestId = () => crypto.randomUUID();

function Studio({
  drafts,
  api,
  logout,
  light,
  toggle,
}: {
  drafts: InterruptedDraft;
  api: CodeClient;
  logout: () => void;
  light: boolean;
  toggle: () => void;
}) {
  const [merging, merge] = useState(false);
  const [linked, showLinked] = useState(false);
  const [routines, showRoutines] = useState(false);
  const [caps, setCaps] = useState<CodeCapabilities | null>(),
    [rows, list] = useState<CodeSummary[]>([]);
  const [id, select] = useState(
    new URLSearchParams(location.search).get('session') ?? sessionStorage.getItem('code-selection') ?? '',
  );
  const [model, selectModel] = useState('');
  useEffect(() => {
    const mq = matchMedia('(min-width:1150px)');
    function adjust() {
      nav(mq.matches);
    }
    mq.addEventListener('change', adjust);
    return () => mq.removeEventListener('change', adjust);
  }, []);
  const [target, choose] = useState(''),
    [session, setSession] = useState<CodeSession>(),
    [search, filter] = useState('');
  const [side, nav] = useState(innerWidth >= 1150),
    [pane, show] = useState<Pane | undefined>(innerWidth >= 1000 ? 'Changes' : undefined);
  const [busy, working] = useState(false),
    [error, warn] = useState(''),
    [reload, refresh] = useState(0);
  const [prompt, type] = useState(''),
    [command, cmd] = useState(''),
    [output, result] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const taskRequest = useRef<TaskRequest | undefined>(undefined);
  const modelFiles = useBuffers();
  const { draft, edit, text, change, changed, dirty, restore, buffers } = modelFiles;

  const [action, confirm] = useState(''),
    [body, note] = useState('');
  const [full, focus] = useState(false);
  useEffect(() => {
    const w = Number(localStorage.getItem('code-width'));
    if (w >= 32 && w <= 68) document.documentElement.style.setProperty('--code-width', w + 'vw');
  }, []);
  const [locationHint, anchor] = useState<{ path: string; line?: number }>();
  const decision = useRef<number | undefined>(undefined);
  const [newName, setNewName] = useState<string>();
  useEffect(() => setNewName(undefined), [id, pane]);

  const selected = session?.id === id ? session : undefined;
  const [choice, chooseTurn] = useState<{ id: string; model: string }>();
  const override =
    selected && caps?.turnModels && choice?.id === id && caps.models?.includes(choice.model)
      ? choice.model
      : undefined;
  const currentModel = selected ? (override ?? selected.model) : model;
  const [approval, approveDebug] = useState('');
  const modelPicker =
    (!id || (selected && caps?.turnModels)) && caps?.models && caps.models.length > 1 ? (
      <select
        aria-label="GAIA model"
        disabled={busy}
        value={currentModel}
        title={id ? 'Model for the next turn' : 'Model for this task'}
        onChange={(e) => {
          approveDebug('');
          if (id) chooseTurn({ id, model: e.target.value });
          else selectModel(e.target.value);
        }}
      >
        {!caps.models.includes(currentModel) && (
          <option disabled value={currentModel}>
            {currentModel}
          </option>
        )}
        {caps.models.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
    ) : (
      <small>{selected?.model ?? caps?.model}</small>
    );
  const review = selected?.review;
  const patches = useMemo(() => parseDiff(review), [review]);
  const ready = selected?.state === 'review' && !busy;
  const active = waiting(selected);
  const scope = JSON.stringify([id, target, selected?.version, currentModel]);
  const canDebug =
    !active &&
    !selected?.routine &&
    (!id || !!selected) &&
    caps?.targets.find((t) => t.id === (selected?.targetId ?? target))?.agentDebug;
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
        prompt,
        files: buffers,
        taskRequest: taskRequest.current,
      });
    };
    window.addEventListener('code-access-ended', saveDraft);
    return () => window.removeEventListener('code-access-ended', saveDraft);
  }, [drafts, caps, id, selected?.targetId, target, currentModel, prompt, buffers]);
  const watch = selected?.state === 'running' && selected.attempt ? selected.id : undefined;
  useEffect(() => {
    if (!watch) return;
    const controller = new AbortController();
    void api.watch(watch, controller.signal, accept).catch(() => {
      /* snapshot polling continues */
    });
    return () => controller.abort();
  }, [api, watch]);
  const pending = useRef<{ key: string; requestId: string } | undefined>(undefined);
  const refreshNow = () => refresh((n) => n + 1);
  function pick(next: string) {
    if (busy) return;
    if (next === id && next) {
      if (innerWidth < 1150) nav(false);
      return;
    }
    if ((dirty || prompt) && !window.confirm('Discard the unsaved draft?')) return;
    approveDebug('');
    taskRequest.current = undefined;
    setRecoveryNotice('');
    sessionStorage.setItem('code-selection', next);
    history.replaceState(null, '', next ? '?session=' + encodeURIComponent(next) : location.pathname);
    focus(false);
    anchor(undefined);
    chooseTurn(undefined);
    select(next);
    setSession(undefined);
    type('');
    edit(undefined);

    setNewName(undefined);
    cmd('');
    result('');
    warn('');

    if (innerWidth < 1150) nav(false);
    show(innerWidth >= 1000 && next ? 'Changes' : undefined);
  }
  function accept(s: CodeSession) {
    setSession((prev) => (prev?.id === s.id && prev.version >= s.version ? prev : s));
  }
  useEffect(() => {
    const abort = new AbortController(),
      options = { signal: abort.signal };
    let timer: number;
    async function poll() {
      try {
        const c = await api.capabilities(options);
        if (abort.signal.aborted) return;
        setCaps(c);
        if (!c) {
          list([]);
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
            choose(saved.target);
            if (c.models?.includes(saved.model)) {
              selectModel(saved.model);
              if (saved.sessionId) chooseTurn({ id: saved.sessionId, model: saved.model });
            }
            type(saved.prompt);
            if (recovered) {
              accept(recovered);
              select(recovered.id);
              sessionStorage.setItem('code-selection', recovered.id);
              if (saved.files.length) {
                restore(saved.files);
                show('Files');
              }
              setRecoveryNotice('Draft recovered. Review any changes before saving.');
              return;
            }
            setRecoveryNotice('Draft recovered. Review before sending.');
          }
        }
        selectModel((old) => (c.models?.includes(old) ? old : (c.model ?? '')));
        choose((old) => (c.targets.some((t) => t.id === old) ? old : (c.targets[0]?.id ?? '')));
        const [all, item] = await Promise.all([
          api.list(options),
          id
            ? api.get(id, options).catch((e) => {
                if (e.status === 404 || e.status === 403) return undefined;
                throw e;
              })
            : undefined,
        ]);
        if (abort.signal.aborted) return;
        warn((old) => (old.includes('offline') ? '' : old));
        list(all);
        if (item) accept(item);
        else if (id) {
          select('');
          edit(undefined);
          result('');
          cmd('');
          type('');

          confirm('');
          show(undefined);
          focus(false);
          setSession(undefined);
          sessionStorage.removeItem('code-selection');
          history.replaceState(null, '', location.pathname);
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
  }, [api, id, reload, edit, drafts, restore]);
  const filePage = useFilePage(api, id, review?.revision, pane === 'Files' && ready);
  const { files } = filePage;
  useEffect(() => {
    const protect = (e: BeforeUnloadEvent) => {
      if (dirty || prompt) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty, prompt]);
  function inspect(name?: Pane) {
    if (!name) focus(false);
    show(name);
    if (innerWidth < 1150) nav(false);
  }
  async function perform(kind: string, path?: string, hunk?: string) {
    if (busy) return;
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
    if (kind === 'open' && modelFiles.buffers.some((b) => b.file.path === path)) {
      modelFiles.select(path);
      return;
    }
    const version = selected?.version ?? 0;
    if (kind === 'task') {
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
          allowDebug: !!(canDebug && !active && scope && approval === scope),
          model: currentModel,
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
        text,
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
      } else if (kind === 'open' && path) {
        const value = await api.file(id, path);
        edit(value);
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
        const value = await submitTask(api, taskRequest.current!);
        approveDebug('');
        type('');
        edit(undefined);
        chooseTurn(undefined);
        select(value.id);
        sessionStorage.setItem('code-selection', value.id);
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
  return (
    <>
      {caps?.projects && linked && (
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
          <button className="veil" aria-label="Dismiss navigation" onClick={() => nav(false)} />
          <aside>
            <header>
              <img src={mark} alt="" />
              GAIA Code
              <button title="Hide sidebar" className="icon" onClick={() => nav(false)}>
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
                title={dirty || prompt ? 'Save or discard the draft first' : undefined}
                disabled={busy || !!dirty || !!prompt}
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
              rows={rows}
              search={search}
              id={id}
              busy={busy}
              pick={pick}
            />

            <footer>
              <button className="icon" onClick={toggle} title="Switch theme">
                {light ? <FiMoon /> : <FiSun />}
              </button>
              <button
                className="icon"
                title="Disconnect"
                onClick={() => {
                  if ((!dirty && !prompt) || window.confirm('Discard the unsaved edit?')) logout();
                }}
              >
                <FiLogOut /> Disconnect
              </button>
            </footer>
          </aside>
        </>
      )}
      <main hidden={!!pane && !!selected && full}>
        <header>
          {!side && (
            <button className="icon" title="Show sidebar" onClick={() => nav(true)}>
              <FiSidebar />
            </button>
          )}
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
              onClick={() => inspect(pane ? undefined : 'Changes')}
            >
              <FiColumns />
            </button>
          )}
        </header>
        <div className="scroll">
          <article>
            {recoveryNotice && <p role="status">{recoveryNotice}</p>}
            {error && <p role="alert">{error}</p>}
            {!id && (
              <div className="intro">
                <img src={mark} alt="" />
                <h1>What are we building?</h1>
                <p>Choose an approved repository. Changes stay on a separate branch until you review them.</p>
              </div>
            )}
            {caps === null && <p>Code access is unavailable.</p>}
            {selected?.routine?.kind === 'checks' && !selected.history?.length && (
              <>
                <h2>{selected.title}</h2>
                <p>{selected.message}</p>
              </>
            )}
            {selected?.history?.map((turn, i) => (
              <div key={i}>
                <div className="ask">{turn.prompt}</div>
                <div className="brand">
                  <img src={mark} alt="" />
                  GAIA <small>{turn.model ?? selected.model} · Task summary</small>
                </div>
                <p>{turn.summary || selected.message}</p>
              </div>
            ))}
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
                    <img alt={item.label + ' browser snapshot'} src={'data:image/jpeg;base64,' + item.jpeg} />
                  </figure>
                ))}
              </details>
            )}
            {selected && (
              <>
                <div role="status" className={'check-state ' + tone}>
                  <CheckIcon /> {status} {active && ' · ' + selected.message}
                </div>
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
                        <small>{c.revision === review.revision ? 'This revision' : 'Earlier revision'}</small>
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
                          ...(verified && review.files?.length && selected.commitRevision !== review.revision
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
          </article>
        </div>
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            if (!inspecting || inspection.data) void perform('task');
          }}
        >
          {!id && (
            <select
              aria-label="Repository"
              value={target}
              onChange={(e) => {
                approveDebug('');
                choose(e.target.value);
              }}
            >
              {caps?.targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} / {t.branch} · {t.host}
                </option>
              ))}
            </select>
          )}
          {inspecting && <LocalStatus status={inspection} />}
          {active ? (
            <div>
              <span>Running in the background</span>
              {selected?.queuedPrompt ? (
                <p>
                  Up next · {selected.queuedModel ?? selected.model} · {selected.queuedPrompt}
                </p>
              ) : (
                selected?.state === 'running' &&
                selected.attempt && (
                  <>
                    <textarea
                      aria-label="Follow-up"
                      rows={2}
                      placeholder="Queue a follow-up…"
                      maxLength={4000}
                      disabled={busy}
                      value={prompt}
                      onChange={(e) => type(e.target.value)}
                    />
                    {modelPicker}
                    <button disabled={!prompt.trim() || busy}>Queue follow-up</button>
                  </>
                )
              )}
              <button
                type="button"
                disabled={busy || selected?.state === 'stopping'}
                onClick={() => perform('stop')}
              >
                Stop task
              </button>
            </div>
          ) : (
            <>
              <textarea
                value={prompt}
                disabled={busy}
                rows={3}
                maxLength={4000}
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
              {canDebug && (
                <label className="debug-consent">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={approval === scope}
                    onChange={(e) => approveDebug(e.target.checked ? scope : '')}
                  />
                  <span>
                    Allow debugging for this turn
                    <small>
                      Shares isolated runtime variables, output and page text with the model. Captures stay in
                      this review.
                    </small>
                  </span>
                </label>
              )}
              <div>
                {modelPicker}
                <button
                  className="primary"
                  title="Send task"
                  disabled={
                    busy ||
                    !!dirty ||
                    !prompt.trim() ||
                    (!id && !target) ||
                    (inspecting && !inspection.data) ||
                    !!(id && !selected) ||
                    selected?.state === 'blocked'
                  }
                >
                  <FiArrowUp />
                </button>
              </div>
            </>
          )}
        </form>
      </main>
      {pane && selected && !full && <Divider />}
      {pane && selected && (
        <section className={'right' + (full ? ' focused' : '')} aria-label="Workspace">
          <Tabs
            key={id}
            pane={pane}
            inspect={inspect}
            file={draft?.path}
            interactive={!!interactive}
            terminal={!local || !!targetGrant?.shell}
            chat={!!caps?.sideChat}
            focus={full}
            expand={focus}
          />
          {error && <p role="alert">{error}</p>}
          <div hidden={pane !== 'Changes'} className="change-page">
            <Changes
              key={'changes-' + id}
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
              <SideChat api={api} id={id} />
            </div>
          )}

          {pane === 'Checks' &&
            (review?.checks.length ? (
              failuresFirst(review.checks).map((c) => (
                <section className="report" key={c.name}>
                  <strong className={c.status === 'failed' ? 'check-failed' : undefined}>
                    {c.status} · {review.revision.slice(0, 9)}
                  </strong>
                  <pre>{c.name + '\n' + c.output}</pre>
                </section>
              ))
            ) : (
              <p>No results for this revision. Select Run checks in the task.</p>
            ))}
          {interactive && pane === 'Files' && (
            <div className="files">
              <FileTabs model={modelFiles} busy={busy} />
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
              {draft ? (
                <>
                  <div className="ops">
                    <strong title={draft.path}>
                      {draft.path}
                      {changed ? ' •' : ''}
                    </strong>
                    {caps?.mergePreview && !local && draft.revision !== 'new' && (
                      <>
                        <button
                          title="Compare this file with the target branch"
                          disabled={!ready || worktree !== 'current' || !!dirty}
                          onClick={() => merge(true)}
                        >
                          <FiGitMerge /> Merge
                        </button>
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
                    )}
                    {draft.revision !== 'new' && (
                      <button
                        disabled={!ready || worktree !== 'current' || !!dirty}
                        onClick={() => {
                          decision.current = selected.version;
                          confirm('delete');
                        }}
                      >
                        Delete…
                      </button>
                    )}
                    <button
                      disabled={!ready || worktree !== 'current' || !changed}
                      onClick={() => perform('save')}
                    >
                      <FiSave /> Save
                    </button>
                  </div>
                  <Suspense fallback={<small>Opening editor…</small>}>
                    <Editor
                      key={draft.path}
                      path={draft.path}
                      editable={ready}
                      text={text}
                      change={change}
                      save={() => {
                        if (changed) void perform('save');
                      }}
                    />
                  </Suspense>
                </>
              ) : (
                <>
                  {newName === undefined ? (
                    <button disabled={!ready || worktree !== 'current'} onClick={() => setNewName('')}>
                      <FiPlus /> New text file
                    </button>
                  ) : (
                    <form
                      className="ops"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const path = newName.trim();
                        if (
                          !path ||
                          files.includes(path) ||
                          modelFiles.buffers.some((b) => b.file.path === path)
                        ) {
                          warn('Choose a new file path.');
                          return;
                        }
                        if (
                          path.split('/').some((part) => ['.', '..', ''].includes(part)) ||
                          /[\\:]/.test(path)
                        ) {
                          warn('Use a relative path such as docs/notes.md');
                          return;
                        }
                        warn('');
                        edit({ path, revision: 'new', content: '' });
                        setNewName(undefined);
                      }}
                    >
                      <input
                        aria-label="New file path"
                        autoFocus
                        placeholder="docs/notes.md"
                        maxLength={511}
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                      />
                      <button className="primary" disabled={!ready || !newName.trim()}>
                        Create
                      </button>
                      <button type="button" onClick={() => setNewName(undefined)}>
                        Cancel
                      </button>
                    </form>
                  )}
                  <FileBrowser {...filePage} ready={ready} open={(p) => perform('open', p)} />
                </>
              )}
            </div>
          )}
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
            <Shell local={local} vt={caps?.vt} key={'shell-' + id} session={selected} api={api} />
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
              <pre>{output}</pre>
              <input
                aria-label="Command"
                placeholder="Enter a command"
                value={command}
                onChange={(e) => cmd(e.target.value)}
              />
              <button disabled={!ready || !command.trim()}>Run command</button>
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
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Access Studio={Studio} />);
