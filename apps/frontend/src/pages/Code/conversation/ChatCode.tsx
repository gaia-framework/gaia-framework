import { useAssistant } from '../../../hooks/useAssistant';
import { useAuth } from '../../../hooks/useAuth';
import { taskState } from '../navigation/taskState';
import { panelSelection } from '../navigation/panelSelection';
import { CodePanelResize, useCodePanelSize } from '../navigation/CodePanelSize';
import { useTheme } from '../../../hooks/useTheme';
import { type KeyboardEvent, type ReactNode, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Form, Offcanvas } from 'react-bootstrap';
import { FiArrowLeft, FiChevronRight, FiCode, FiExternalLink, FiShield, FiSliders, FiZap } from 'react-icons/fi';
import type { CodeCapabilities, CodeSummary } from '@gaia-framework/code-preview-client';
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

function useTaskPreferences(user: string, caps: CodeCapabilities | null) {
  const policy = caps?.chatTasks ? caps.chatTaskPolicy : undefined;
  const { settings, setSettings } = useSettings();
  const scope = interactivePreferenceKey(user);
  const chatTasksEnabled = !!scope && !!policy && settings.codeChat?.scope === scope && settings.codeChat.policy === policy;
  const mode = chatTasksEnabled ? policy : undefined;
  const launcherMode = chatMode(mode, !!settings.enabledTools?.prepare_code_task);
  return { settings, setSettings, scope, policy, chatTasksEnabled, launcherMode };
}

function CodeOptions({ preferences, supported, welcome }: Readonly<{
  preferences: ReturnType<typeof useTaskPreferences>; supported: boolean; welcome: boolean;
}>) {
  const { settings, setSettings, scope, policy, chatTasksEnabled } = preferences;
  const suggestions = !!settings.enabledTools?.prepare_code_task;
  return (
    <>
      <p className="code-scope">These settings apply to your personal chats.</p>
      <div className="code-suggestion-options">
        <div className="code-option">
          <Form.Check
            type="switch"
            id="suggest-code-tasks"
            label="Suggest coding tasks"
            aria-describedby="code-suggestion-description"
            checked={suggestions}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setSettings((previous) => ({
                ...previous,
                enabledTools: { ...previous.enabledTools, prepare_code_task: checked },
              }));
            }}
          />
          <p id="code-suggestion-description">GAIA can draft a task. You choose the repository and review the request before starting it.</p>
        </div>
        {supported && scope && policy && (
          <div className="code-option">
            <Form.Check
              type="switch"
              id="control-code-tasks"
              label="Manage coding tasks from chat"
              aria-describedby="code-control-description code-control-policy"
              checked={chatTasksEnabled}
              onChange={event => {
                const codeChat = event.currentTarget.checked ? { scope, policy } : undefined;
                setSettings(previous => ({ ...previous, codeChat }));
              }}
            />
            <p id="code-control-description">
              GAIA can find approved repositories, start, continue or stop tasks, and check results.
            </p>
            <p id="code-control-policy" className="code-control-policy">
              {policy === 'automatic'
                ? <><FiZap aria-hidden="true" /> When enabled, requests run without another confirmation.</>
                : <><FiShield aria-hidden="true" /> You confirm before work starts, continues or stops.</>}
            </p>
          </div>
        )}
      </div>
      <div className="code-chat-help">
        {welcome && (
          <section>
            <h3>{suggestions || chatTasksEnabled ? 'Try asking GAIA' : 'Start a task manually'}</h3>
            <p>{examplePrompt(suggestions, chatTasksEnabled)}</p>
          </section>
        )}
        <section>
          <h3>GitHub</h3>
          <p>Publishing requires separate permission.</p>
          <a href="/integrations/github" target="_blank" rel="noreferrer">
            Manage GitHub connection <FiExternalLink aria-hidden="true" />
          </a>
        </section>
      </div>
    </>
  );
}

function examplePrompt(suggestions: boolean, management: boolean) {
  if (management) return '“Use GAIA Code to run the tests in my calendar repository.”';
  if (suggestions) return '“Draft a coding task to fix the calendar’s start of week.”';
  return 'Send a message, then choose New coding task above the message box. You can leave both settings off.';
}

function ChatLauncher({ origin, draft, row, count, link, open, mode, onOpen }: Readonly<{
  origin: string; draft?: CodeDraft; row?: CodeSummary; count: number;
  link?: string | null; open: boolean; mode?: string; onOpen: () => void;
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
        {row && !draft && <FiChevronRight className="code-task-disclosure" aria-hidden="true" />}
        {!origin && mode && <span className="code-chat-state">{mode}</span>}
      </button>
      {row && !draft && link && (
        <a className="code-chat-link" href={link} target="_blank" rel="noopener noreferrer">
          Open in GAIA Code <FiExternalLink aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function chatMode(policy: 'confirm' | 'automatic' | undefined, suggestions: boolean) {
  if (policy === 'automatic') return 'Automatic';
  if (policy === 'confirm') return 'Confirm first';
  return suggestions ? 'Suggestions' : undefined;
}

function panelHeading(review?: CodeDraft, submitted?: string, row?: CodeSummary, manual?: CodeInput) {
  if (review && submitted !== review.id) return 'Review coding task';
  return (row && !manual) || submitted ? 'Coding tasks' : 'New coding task';
}

function ChatPanelHeader({ title, settings, canToggle, onToggle }: Readonly<{
  title: string;
  settings: boolean;
  canToggle: boolean;
  onToggle: () => void;
}>) {
  const label = settings ? 'Back to tasks' : 'Code settings';
  return (
    <Offcanvas.Header closeButton>
      <Offcanvas.Title id="chat-code-title">
        {(!settings || !canToggle) && <FiCode aria-hidden="true" />}
        {settings ? 'Coding task settings' : title}
      </Offcanvas.Title>
      {canToggle && (
        <button
          type="button"
          aria-label={label}
          className="code-settings-toggle"
          aria-expanded={settings}
          aria-controls="chat-code-settings"
          title={label}
          onClick={onToggle}
        >
          {settings ? <FiArrowLeft aria-hidden="true" /> : <FiSliders aria-hidden="true" />}
        </button>
      )}
    </Offcanvas.Header>
  );
}

function containPickerEscape(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape') return;
  // Let the browser dismiss its topmost picker before Bootstrap closes the drawer.
  if (event.currentTarget.querySelector('dialog[open], [popovertarget][aria-expanded="true"]')) {
    event.stopPropagation();
  }
}

function ChatPanel({ origin, messages, user, activeRunId }: Props & { user: string }) {
  const preference = useMemo(() => panelSelection(user, origin), [user, origin]);
  const { theme } = useTheme();
  const caps = useCodeCapabilities();
  const { codeService } = useServices();
  const [row, setRow] = useState<CodeSummary>();
  const [count, setCount] = useState(0);
  const preferences = useTaskPreferences(user, caps);
  const { chatTasksEnabled, launcherMode } = preferences;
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
  const settingsVisible = !!caps.chatDelegation && showOptions;
  const panelTitle = panelHeading(review, submitted, row, manual);
  return (
    <div className={origin ? 'code-shortcut' : 'code-shortcut code-chat-welcome'}>
      <ChatLauncher origin={origin} draft={draft} row={row} count={count} link={link}
        open={open} mode={launcherMode} onOpen={() => {
          setReview((prior) => (prior && prior.id === draft?.id ? prior : draft));
          setShowOptions(!origin);
          setOpen(true);
        }} />
      <Offcanvas
        data-bs-theme={theme}
        placement="end"
        show={open}
        onHide={() => setOpen(false)}
        onKeyDown={containPickerEscape}
        aria-labelledby="chat-code-title"
        style={{ width: !origin ? 'min(29rem, 100vw)' : 'min(' + size.width + 'px, 100vw)' }}
        className="code-sheet"
      >
        <ChatPanelHeader
          title={panelTitle}
          settings={settingsVisible}
          canToggle={!!origin && !!caps.chatDelegation}
          onToggle={() => setShowOptions((value) => !value)}
        />
        {caps.chatDelegation && (
          <Offcanvas.Body id="chat-code-settings" hidden={!settingsVisible}>
            <CodeOptions preferences={preferences} supported={!!caps.chatTasks} welcome={!origin} />
          </Offcanvas.Body>
        )}
        <Offcanvas.Body hidden={settingsVisible || !origin}>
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
