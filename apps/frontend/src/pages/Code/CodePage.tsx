import type { CodeDraft, CodeInput, CodeRequest } from './codeDraft';
import { CodeMonitor } from './CodeMonitor';
import {
  Routines,
  Checks,
  ContextMeter,
  QuestionCard,
  TurnActivity,
  TurnText,
  useCodeReasoning,
  ApprovalCard,
  ModelPicker,
} from '@gaia-framework/code-preview-client/react';
import { AuthorizeCode } from './AuthorizeCode';
import { Sessions } from './Sessions';
import type { Organization } from '@gaia-framework/code-preview-client';
import { codeLink } from './handoff';
import { env } from '../../config/env';
import { ReviewDiff } from './ReviewDiff';
import { PairCode, ReviewActions } from './ReviewActions';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CodeCapabilities,
  CodeClient,
  CodeSession,
  CodeSummary,
} from '@gaia-framework/code-preview-client';
import { Button, Form, Alert } from 'react-bootstrap';
import { FiArrowUp, FiCode, FiGitBranch, FiLock, FiPlay, FiSquare } from 'react-icons/fi';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useCodeAccess } from './useCodeCapabilities';
import './CodePage.css';

export default function CodePage() {
  const { currentUser } = useAuth();
  const { codeService } = useServices();
  const { theme } = useTheme();
  const { caps, loading, failed, message, retry } = useCodeAccess();
  return (
    <main className="workspace-page-scroll code-page" data-bs-theme={theme}>
      <div className="workspace-page-body">
        <WorkspacePageHeader
          title="Code"
          icon={<FiCode />}
          description="Delegate a task and review changes on an approved checkout."
        />
        {caps?.canPair && codeService && currentUser && (
          <AuthorizeCode key={currentUser.id} api={codeService} />
        )}
        {caps && codeService && currentUser ? (
          <SessionManager
            initial={new URLSearchParams(window.location.search).get('session') ?? undefined}
            key={currentUser.id}
            api={codeService}
            caps={caps}
          />
        ) : (
          <div role="status">
            {loading ? (
              <p>Checking repository access…</p>
            ) : (
              <>
                <p>
                  {failed
                    ? 'Couldn’t reach GAIA Code. Retrying…'
                    : message ?? 'Code sessions are unavailable for this account.'}
                </p>
                {env.CODE_PREVIEW && (
                  <Button variant="outline-secondary" onClick={retry}>
                    Check again
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

function active(state: string) {
  return ['running', 'queued', 'stopping'].includes(state);
}

export function SessionManager({
  api,
  caps,
  initial,
  origin,
  draft,
  onSubmitted,
  onDraftChange,
  manual,
  onManualChange,
  request,
  onSelection,
}: {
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
}) {
  const [routines, showRoutines] = useState(false);
  const [org, setOrg] = useState<Organization>();
  const [list, setList] = useState<CodeSummary[]>([]);
  const [selection, setSelection] = useState<string | undefined>(initial);
  const [detail, setDetail] = useState<CodeSession>();
  const [pendingDraft, setPendingDraft] = useState(draft);
  const input = draft ?? (initial ? undefined : manual);
  const [prompt, setPrompt] = useState(input?.task ?? '');
  const [model, setModel] = useState(
    input?.model && caps.models?.includes(input.model) ? input.model : caps.model,
  );
  const [target, setTarget] = useState(
    input ? (caps.targets.find((item) => item.id === input.targetId)?.id ?? '') : (caps.targets[0]?.id ?? ''),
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
    async function refresh() {
      try {
        const [rows, organization] = await Promise.all([
          api.list({ signal }, origin),
          caps.projects ? api.organization().catch(() => undefined) : undefined,
        ]);
        if (signal.aborted) return;
        const found = selection ? await api.get(selection, { signal }) : undefined;
        if (signal.aborted) return;
        backoff = 3000;
        setConnection('');
        const current = found && receive(found);
        const summaries = rows.map((row) =>
          row.id === current?.id && row.version < current.version ? { ...current, origin: row.origin } : row,
        );
        setOrg(organization);
        setList(origin ? summaries.filter((item) => item.origin === origin) : summaries);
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
    if (id && id === selection) return;
    latest.current = undefined;
    setDetail(undefined);
    choose(undefined);
    setSelection(id);
    onSelection?.(id);
    onManualChange?.();
    setPendingDraft(undefined);
    setPrompt('');
    setNotice('');
    operation.current = null;
  }
  const selected = !connection && selection && detail?.id === selection ? detail : undefined;
  const link = selected && codeLink(env.CODE_ORIGIN, selected.id);
  const watching = selected?.state === 'running' && selected.attempt ? selected.id : undefined;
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
  const [choice, choose] = useState<{ id: string; model: string }>();
  const override =
    selected && caps.turnModels && choice?.id === selected.id && caps.models?.includes(choice.model)
      ? choice.model
      : undefined;
  const destination = !selection && caps.targets.find((item) => item.id === target);
  const turnModel = override ?? selected?.model ?? model ?? caps.models?.[0] ?? '';
  const reasoning = useCodeReasoning(caps, turnModel, selected);
  const settings = reasoning.requested === undefined ? {} : { reasoningEffort: reasoning.requested };
  const lastTurn = selected?.history?.at(-1);
  const usage = turnModel === (lastTurn?.model ?? selected?.model) ? lastTurn?.activity?.context : undefined;
  const showModel = (!selection || (selected && caps.turnModels)) && (caps.models?.length ?? 0) > 1;
  const singleForm = pendingDraft || (origin && caps.canCreate && !list.length && !selection && !connection);
  const queueable = selected?.state === 'running' && !!selected.attempt && !selected.queuedPrompt;
  const canContinue = queueable || (selected && ['review', 'failed', 'stopped'].includes(selected.state));
  async function submit(stop = false) {
    if (sending.current || (selection && !selected)) return;
    if (stop && (!selected || !['queued', 'running'].includes(selected.state))) return;
    if (!stop && (!prompt.trim() || (selected ? !canContinue : !caps.canCreate || !target))) return;
    const key = JSON.stringify([selection, selected?.version, target, model, override, settings, prompt, stop]);
    if (operation.current?.key !== key)
      operation.current = {
        key,
        requestId: pendingDraft && !selection ? 'draft-' + pendingDraft.id : crypto.randomUUID(),
      };
    const { requestId } = operation.current;
    sending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const value = selected
        ? await (stop
            ? api.stop(selected.id, { requestId, version: selected.version, attempt: selected.attempt })
            : queueable
              ? api.queue(selected.id, {
                  requestId,
                  version: selected.version,
                  attempt: selected.attempt!,
                  model: override,
                  ...settings,
                  prompt: prompt.trim(),
                })
              : api.turn(selected.id, {
                  requestId,
                  model: override,
                  ...settings,
                  version: selected.version,
                  prompt: prompt.trim(),
                }))
        : await api.create({ requestId, targetId: target, model, ...settings, prompt: prompt.trim(), origin });
      choose(undefined);
      if (pendingDraft && !selected) {
        onSubmitted?.(pendingDraft.id);
        setPendingDraft(undefined);
      }
      setSelection(value.id);
      onSelection?.(value.id);
      if (!selected && !pendingDraft) onManualChange?.();
      receive(value);
      setPrompt('');
      operation.current = null;
    } catch {
      setNotice('Could not confirm the request. Check the latest status before retrying.');
    } finally {
      sending.current = false;
      setBusy(false);
      setReload((n) => n + 1);
    }
  }
  return (
    <>
      {connection && (
        <Alert role="status" variant="warning">
          {connection}
        </Alert>
      )}
      {notice && <Alert variant="warning">{notice}</Alert>}
      {caps.routines && routines && (
        <Routines
          api={api}
          integrations={
            origin
              ? undefined
              : (r) => (
                  <CodeMonitor
                    caps={caps}
                    key={r.id + r.revision}
                    source={{ routineId: r.id, revision: r.revision }}
                  />
                )
          }
          capabilities={caps}
          onClose={() => showRoutines(false)}
          onStarted={(row) => {
            showRoutines(false);
            select(row.id);
            receive(row);
            setReload((n) => n + 1);
          }}
        />
      )}
      <div className={singleForm ? 'code-grid code-draft' : 'code-grid'}>
        {!singleForm && (
          <div>
            <div className="d-flex flex-wrap gap-2 mb-3 code-toolbar">
              {caps.canPair && !origin && <PairCode api={api} />}
              {caps.routines && !origin && (
                <Button
                  variant="outline-secondary"
                  disabled={busy || !!prompt.trim()}
                  onClick={() => showRoutines(true)}
                >
                  Routines
                </Button>
              )}
              {caps.canCreate && (
                <Button disabled={busy} onClick={() => select()}>
                  New task
                </Button>
              )}
              <Button
                disabled={busy}
                variant="outline-secondary"
                onClick={() => {
                  setNotice('');
                  setReload((n) => n + 1);
                }}
              >
                Refresh
              </Button>
            </div>
            <Sessions list={list} org={org} selection={selection} busy={busy} select={select} />
          </div>
        )}
        <section aria-label="Task details">
          {selected && (
            <>
              <div className="d-flex align-items-start flex-wrap gap-2 mb-2 code-details-heading">
                <h2 className="h5 flex-grow-1 m-0">{selected.title}</h2>
                {link && (
                  <a
                    className="btn btn-sm btn-outline-secondary"
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open in GAIA Code
                  </a>
                )}
              </div>
              <p className="session-location">
                {selected.repository} / {selected.branch} · {selected.host}
              </p>
              <p role="status">
                {selected.state}{!selected.history?.length && ' · ' + selected.model}
              </p>
              {selected.compaction && !selected.history?.some((turn) =>
                turn.activity?.entries.some((entry) => entry.kind === 'compaction' && entry.at === selected.compaction?.at)
              ) && (
                <p role="status" className="small text-body-secondary">
                  {selected.compaction.state === 'compacting'
                    ? 'Compacting context…'
                    : selected.compaction.state === 'compacted'
                      ? 'Context automatically compacted'
                      : 'Context compaction was interrupted'}
                </p>
              )}
              {caps.toolApprovals && selected.approval ? (
                <ApprovalCard
                  key={selected.approval.id}
                  id={selected.id}
                  api={api}
                  approval={selected.approval}
                  refresh={() => setReload((n) => n + 1)}
                />
              ) : caps.questions && selected.question && (
                <QuestionCard
                  key={selected.question.id}
                  id={selected.id}
                  api={api}
                  question={selected.question}
                  refresh={() => setReload((n) => n + 1)}
                />
              )}
              {caps.ci && selected.github && selected.pushed && (
                <Checks key={selected.id + selected.pushed} api={api} session={selected} />
              )}
              {!origin && caps.statusTools && caps.ci && selected.github && selected.pushed && (
                <CodeMonitor
                  caps={caps}
                  key={selected.id + selected.pushed}
                  source={{ sessionId: selected.id, publishedSha: selected.pushed }}
                />
              )}
              {selected.history?.map((turn, i, turns) => (
                <details key={selected.id + ':' + i} open={i === turns.length - 1}>
                  <summary>{i === turns.length - 1 ? 'Current turn' : turn.prompt.slice(0, 80)}</summary>
                  <p>{turn.prompt}</p>
                  <TurnActivity
                    api={api}
                    sessionId={selected.id}
                    activity={turn.activity}
                    summary={turn.summary}
                    model={turn.model ?? selected.model}
                    reasoningEffort={turn.reasoningEffort}
                    message={selected.message}
                  />
                  {turn.summary && (
                    <p><TurnText text={turn.summary} /></p>
                  )}
                  {turn.clarifications?.map((item, index) => (
                    <blockquote key={index} className="border-start ps-3">
                      {item.question}
                      <div>{item.answer ?? 'Skipped'}</div>
                    </blockquote>
                  ))}
                </details>
              ))}
              {selected.message && selected.message !== selected.history?.at(-1)?.summary &&
                selected.history?.at(-1)?.activity?.status !== 'running' && <p>{selected.message}</p>}
              {selected.queuedPrompt && (
                <Alert variant="info">
                  Up next · {selected.queuedModel ?? selected.model} · {selected.queuedPrompt}
                </Alert>
              )}
              {selected.review && (
                <>
                  <ReviewDiff
                    key={selected.id + ':' + selected.version}
                    session={selected}
                    api={api}
                    enabled={caps.reviewScopes}
                  />
                  {selected.comments?.map((c, i) => (
                    <blockquote key={i} className="border-start ps-3">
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
                  {selected.review.checks.map((check, i) => (
                    <details key={i}>
                      <summary>
                        {check.name} · {check.status}
                      </summary>
                      <pre>{check.output}</pre>
                    </details>
                  ))}
                </>
              )}
              <ReviewActions
                key={selected.id}
                api={api}
                caps={caps}
                session={selected}
                onUpdate={(value) => {
                  if (value) receive(value);
                  setReload((n) => n + 1);
                }}
              />
              {['running', 'queued'].includes(selected.state) && (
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
          {((!selection && caps.canCreate) || canContinue) && (
            <Form
              className="d-grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {origin && !selection && (
                <p className="code-task-intro text-body-secondary">
                  {pendingDraft ? 'Review the instructions before starting. ' : ''}
                  GAIA works in a separate checkout. You approve any push or pull request.
                </p>
              )}
              <div className="code-target-fields">
                {!selection && (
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
                      title={
                        destination
                          ? [destination.name, destination.host, destination.branch].join(' · ')
                          : undefined
                      }
                      aria-describedby={destination ? 'code-destination' : undefined}
                    >
                      {!target && (
                        <option value="" disabled>
                          Choose a repository and host
                        </option>
                      )}
                      {caps.targets.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} · {item.host}
                          {caps.targets.some(
                            (other) =>
                              other.id !== item.id && other.host === item.host && other.name === item.name,
                          )
                            ? ' / ' + item.branch
                            : ''}
                        </option>
                      ))}
                    </Form.Select>
                    {destination && (
                      <small role="status" id="code-destination" className="code-destination">
                        <FiGitBranch aria-hidden="true" /> Base branch <strong>{destination.branch}</strong>
                      </small>
                    )}
                  </div>
                )}
                {(showModel || reasoning.available) && (
                  <div className="code-turn-options">
                    <ModelPicker
                      models={showModel && caps.models ? caps.models : [turnModel]}
                      model={turnModel}
                      disabled={busy}
                      reasoning={reasoning}
                      onModel={(value) =>
                        selected ? choose({ id: selected.id, model: value }) : setModel(value)
                      }
                    />
                  </div>
                )}
              </div>
              <Form.Label htmlFor="code-request" className="mt-2 mb-0">
                {selection ? 'Follow-up' : 'Task'}
              </Form.Label>
              <Form.Control
                as="textarea"
                rows={pendingDraft ? 8 : singleForm ? 7 : 3}
                placeholder={
                  queueable
                    ? 'Queue a follow-up…'
                    : selection
                    ? 'Ask for another change or a check…'
                    : 'Describe what you want to change, investigate or test…'
                }
                id="code-request"
                value={prompt}
                disabled={busy}
                onChange={(e) => setPrompt(e.target.value)}
                maxLength={4000}
              />
              <div className="code-submit">
                <ContextMeter usage={usage} />
                {origin && !selection && (
                  <span className="code-privacy text-body-secondary">
                    <FiLock aria-hidden="true" />
                    Only task instructions are shared from this chat.
                  </span>
                )}
                <Button
                  type="submit"
                  className={selection && !queueable ? 'code-round-action' : undefined}
                  title={selection && !queueable ? 'Send follow-up' : undefined}
                  disabled={busy || !prompt.trim() || (!selection && !target)}
                >
                  {origin && !selection && <FiPlay aria-hidden="true" />}
                  {queueable ? 'Queue follow-up' : selection ? (
                    <>
                      <FiArrowUp aria-hidden="true" />
                      <span className="visually-hidden">Send follow-up</span>
                    </>
                  ) : 'Start task'}
                </Button>
              </div>
            </Form>
          )}
        </section>
      </div>
    </>
  );
}
