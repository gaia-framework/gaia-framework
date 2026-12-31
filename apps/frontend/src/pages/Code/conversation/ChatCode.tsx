import { useAssistant } from '../../../hooks/useAssistant';
import { useAuth } from '../../../hooks/useAuth';
import { taskState } from '../navigation/taskState';
import { panelSelection } from '../navigation/panelSelection';
import { CodePanelResize, useCodePanelSize } from '../navigation/CodePanelSize';
import { useTheme } from '../../../hooks/useTheme';
import { type ReactNode, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Form, Offcanvas } from 'react-bootstrap';
import { FiCode, FiExternalLink, FiSliders } from 'react-icons/fi';
import type { CodeSummary } from '@gaia-framework/code-preview-client';
import { useCodeCapabilities } from '../access/useCodeCapabilities';
import { useServices } from '../../../hooks/useServices';
import { useSettings } from '../../../hooks/useSettings';
import type { ChatMessage } from '../../../types';
import { latestCodeDraft, type CodeDraft, type CodeInput, type CodeRequest } from './codeDraft';
import { codeLink } from './handoff';
import { env } from '../../../config/env';
import { interactivePreferenceKey } from '../../../hooks/useInteractivePreference';
import '../CodePage.css';

const SessionManager = lazy(async () => ({ default: (await import('../CodePage')).SessionManager }));

type Props = { origin: string; messages: ChatMessage[]; activeRunId?: string };

export default function ChatCode(props: Readonly<Props>) {
  const { currentUser } = useAuth();
  const { activeAssistantId, currentAssistant } = useAssistant();
  if (!currentUser || activeAssistantId || currentAssistant) return null;
  return <ChatPanel key={JSON.stringify([currentUser.id, props.origin])} {...props} user={currentUser.id} />;
}

function shortcutLabel(draft?: CodeDraft, row?: CodeSummary, count = 0): ReactNode {
  if (draft) return <>Review coding task <span>{draft.task}</span></>;
  if (!row) return 'New coding task';
  return (
    <>
      <span className="code-chat-project">{row.repository}</span>
      <span className="code-chat-host">{row.host}</span>
      <output className="code-chat-state" data-state={row.state}>{taskState(row)}</output>
      {count > 1 && <span className="code-chat-count" title="More tasks in this chat">+{count - 1}</span>}
    </>
  );
}

function useTaskPreferences(user: string, policy: 'automatic' | 'confirm' | undefined) {
  const { settings, setSettings } = useSettings();
  const scope = interactivePreferenceKey(user);
  const chatTasksEnabled = !!scope && !!policy && settings.codeChat?.scope === scope && settings.codeChat.policy === policy;
  return { settings, setSettings, scope, policy, chatTasksEnabled };
}

function CodeOptions({ preferences, showOptions, supported }: Readonly<{
  preferences: ReturnType<typeof useTaskPreferences>; showOptions: boolean; supported: boolean;
}>) {
  const { settings, setSettings, scope, policy, chatTasksEnabled } = preferences;
  return (
    <div className="code-suggestion-options" id="chat-code-settings" hidden={!showOptions}>
      <Form.Check
        type="switch"
        id="suggest-code-tasks"
        label="Suggest coding tasks in personal chats"
        checked={!!settings.enabledTools?.prepare_code_task}
        onChange={(event) => {
          const checked = event.currentTarget.checked;
          setSettings((previous) => ({
            ...previous,
            enabledTools: { ...previous.enabledTools, prepare_code_task: checked },
          }));
        }}
      />
      <small className="text-body-secondary">
        Review a proposed task and choose a repository before you start.
      </small>
      {supported && scope && policy && <>
        <Form.Check
          type="switch"
          className="mt-3"
          id="control-code-tasks"
          label="Manage coding tasks from chat"
          checked={chatTasksEnabled}
          onChange={event => {
            const codeChat = event.currentTarget.checked ? { scope, policy } : undefined;
            setSettings(previous => ({ ...previous, codeChat }));
          }}
        />
        <small className="text-body-secondary">
          GAIA can find approved repositories, check results and start, continue or stop tasks.
          {' '}{policy === 'automatic'
            ? 'Requests run without another confirmation.'
            : 'You confirm before work starts, continues or stops.'} Publishing requires separate permission.
        </small>
      </>}
      <div className="mt-2"><a href="/integrations/github" target="_blank" rel="noreferrer">Manage GitHub connection <FiExternalLink /></a></div>
    </div>
  );
}

function ChatLauncher({ origin, draft, row, count, link, open, enabled, onOpen }: Readonly<{
  origin: string; draft?: CodeDraft; row?: CodeSummary; count: number;
  link?: string | null; open: boolean; enabled: boolean; onOpen: () => void;
}>) {
  return (
    <div className={row && !draft ? 'code-chat-card' : undefined}>
      <button
        type="button"
        title={draft ? 'Review coding task' : row?.title}
        className="btn btn-sm"
        onClick={onOpen}
        aria-expanded={open}
      >
        <FiCode />{' '}
        {origin ? shortcutLabel(draft, row, count) : 'Coding tasks'}
        {!origin && enabled && <span className="code-chat-state">On</span>}
      </button>
      {row && !draft && link && (
        <a className="code-chat-link" href={link} target="_blank" rel="noopener noreferrer">
          Open in GAIA Code <FiExternalLink aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function panelHeading(origin: string, reviewing: boolean, showTasks: boolean) {
  if (!origin) return 'Coding tasks in personal chats';
  if (reviewing) return 'Review coding task';
  return showTasks ? 'Coding tasks' : 'New coding task';
}

function ChatPanel({ origin, messages, user, activeRunId }: Props & { user: string }) {
  const preference = useMemo(() => panelSelection(user, origin), [user, origin]);
  const { theme } = useTheme();
  const caps = useCodeCapabilities();
  const { codeService } = useServices();
  const [row, setRow] = useState<CodeSummary>();
  const [count, setCount] = useState(0);
  const preferences = useTaskPreferences(user, caps?.chatTaskPolicy);
  const { chatTasksEnabled } = preferences;
  const link = row && codeLink(env.CODE_ORIGIN || caps?.webOrigin || '', row.id);
  const messageCount = messages.length;
  // A tool can start a checkout without adding another chat message.
  const dispatching = chatTasksEnabled && !!activeRunId;
  const suggestion = caps?.chatDelegation && caps.canCreate ? latestCodeDraft(messages) : undefined;
  const suggestionId = suggestion?.id;
  const [showOptions, setShowOptions] = useState(false);
  const [review, setReview] = useState<CodeDraft>();
  const [manual, setManual] = useState<CodeInput>();
  const request = useRef<CodeRequest | null>(null);
  const [submitted, setSubmitted] = useState<string>();
  const [available, setAvailable] = useState<string>();
  const draft =
    suggestion && submitted !== suggestion.id && available === suggestion.id ? suggestion : undefined;
  const [open, setOpen] = useState(false);
  const size = useCodePanelSize();
  useEffect(() => {
    if (!origin || !caps || !codeService || open) return;
    const abort = new AbortController();
    let timer: number;
    let pending = false;
    async function refresh() {
      if (pending || abort.signal.aborted) return;
      pending = true;
      clearTimeout(timer);
      let delay = dispatching ? 2500 : 12000;
      try {
        if (!document.hidden) {
          const rows = await codeService!.list({ signal: abort.signal }, origin);
          if (!abort.signal.aborted) {
            const scoped = rows.filter((r) => r.origin === origin);
            const started = scoped.find((r) => suggestionId && r.draftId === suggestionId);
            const active = scoped.find(task => task.state === 'running' || task.state === 'stopping' || task.state === 'queued');
            if (active) delay = 2500;
            setCount(scoped.length);
            setRow(started ?? active ?? preference.restore(scoped) ?? scoped[0]);
            setAvailable(started ? undefined : suggestionId);
          }
        }
      } catch {
        if (!abort.signal.aborted) {
          setAvailable(undefined);
          setRow(undefined);
        }
      }
      pending = false;
      if (!abort.signal.aborted) timer = window.setTimeout(refresh, delay);
    }
    void refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      abort.abort();
      clearTimeout(timer);
    };
  }, [codeService, origin, caps, open, suggestionId, messageCount, preference, dispatching]);
  if (!caps || !codeService || (!origin && !caps.chatDelegation)) return null;
  if (origin && activeRunId && !open && !row && !draft) return null;
  const panelTitle = panelHeading(origin, !!review && submitted !== review.id, !!(row && !manual) || !!submitted);
  return (
    <div className={origin ? 'code-shortcut' : 'code-shortcut code-chat-welcome'}>
      <ChatLauncher origin={origin} draft={draft} row={row} count={count} link={link}
        open={open} enabled={chatTasksEnabled} onOpen={() => {
          setReview((prior) => (prior && prior.id === draft?.id ? prior : draft));
          setShowOptions(!origin);
          setOpen(true);
        }} />
      <Offcanvas
        data-bs-theme={theme}
        placement="end"
        show={open}
        onHide={() => setOpen(false)}
        aria-labelledby="chat-code-title"
        style={{ width: !origin ? 'min(29rem, 100vw)' : 'min(' + size.width + 'px, 100vw)' }}
        className="code-sheet"
      >
        <Offcanvas.Header closeButton>
          <Offcanvas.Title id="chat-code-title">
            <FiCode aria-hidden="true" />
            {panelTitle}
          </Offcanvas.Title>
          {origin && caps.chatDelegation && (
            <button
              type="button"
              aria-label="Code settings"
              className="code-settings-toggle"
              aria-expanded={showOptions}
              aria-controls="chat-code-settings"
              title="Code settings"
              onClick={() => setShowOptions((value) => !value)}
            >
              <FiSliders aria-hidden="true" />
            </button>
          )}
        </Offcanvas.Header>
        <Offcanvas.Body>
          {caps.chatDelegation && (
            <CodeOptions preferences={preferences} showOptions={showOptions} supported={!!caps.chatTasks} />
          )}
          {!origin && (
            <p className="text-body-secondary">
              Ask for repository work in your first message. Try “Use GAIA Code to check the tests in my calendar repository.”
              You can also choose a repository and start a task manually after sending a message.
            </p>
          )}
          {origin && <Suspense fallback={<output className="d-block">Loading Code…</output>}>
            <SessionManager
              api={codeService}
              caps={caps}
              origin={origin}
              initial={review || manual ? undefined : row?.id}
              manual={manual}
              onManualChange={setManual}
              request={request}
              draft={review}
              onDraftChange={setReview}
              onSubmitted={setSubmitted}
              onSelection={preference.remember}
            />
          </Suspense>}
        </Offcanvas.Body>
        {origin && <CodePanelResize {...size} />}
      </Offcanvas>
    </div>
  );
}
