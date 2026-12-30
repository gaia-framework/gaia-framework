import { useAuth } from '../../../hooks/useAuth';
import { panelSelection } from '../navigation/panelSelection';
import { CodePanelResize, useCodePanelSize } from '../navigation/CodePanelSize';
import { useTheme } from '../../../hooks/useTheme';
import { type ReactNode, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Form, Offcanvas } from 'react-bootstrap';
import { FiCode, FiGitBranch, FiSliders } from 'react-icons/fi';
import type { CodeSummary } from '@gaia-framework/code-preview-client';
import { useCodeCapabilities } from '../access/useCodeCapabilities';
import { useServices } from '../../../hooks/useServices';
import { useSettings } from '../../../hooks/useSettings';
import type { ChatMessage } from '../../../types';
import { latestCodeDraft, type CodeDraft, type CodeInput, type CodeRequest } from './codeDraft';
import '../CodePage.css';

const SessionManager = lazy(async () => ({ default: (await import('../CodePage')).SessionManager }));

type Props = { origin: string; messages: ChatMessage[] };

export default function ChatCode(props: Readonly<Props>) {
  const { currentUser } = useAuth();
  if (!currentUser) return null;
  return <ChatPanel key={JSON.stringify([currentUser.id, props.origin])} {...props} user={currentUser.id} />;
}

function shortcutLabel(draft?: CodeDraft, row?: CodeSummary): ReactNode {
  if (draft) return <>Review coding task <span>{draft.task}</span></>;
  if (!row) return 'Delegate a coding task';
  return (
    <>
      <span>{row.title}</span> <FiGitBranch /> {row.repository} · {row.state}
    </>
  );
}

function ChatPanel({ origin, messages, user }: Props & { user: string }) {
  const preference = useMemo(() => panelSelection(user, origin), [user, origin]);
  const { theme } = useTheme();
  const caps = useCodeCapabilities();
  const { settings, setSettings } = useSettings();
  const { codeService } = useServices();
  const [row, setRow] = useState<CodeSummary>();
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
    if (!caps || !codeService || open) return;
    const abort = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        if (!document.hidden) {
          const rows = await codeService!.list({ signal: abort.signal }, origin);
          if (!abort.signal.aborted) {
            const scoped = rows.filter((r) => r.origin === origin);
            const started = scoped.find((r) => suggestionId && r.draftId === suggestionId);
            setRow(preference.restore(scoped) ?? started ?? scoped[0]);
            setAvailable(started ? undefined : suggestionId);
          }
        }
      } catch {
        if (!abort.signal.aborted) {
          setAvailable(undefined);
          setRow(undefined);
        }
      }
      if (!abort.signal.aborted) timer = window.setTimeout(refresh, 8000);
    }
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [codeService, origin, caps, open, suggestionId, preference]);
  if (!caps || !codeService) return null;
  const panelTitle = (row && !manual) || submitted ? 'Coding tasks' : 'New coding task';
  return (
    <div className="code-shortcut">
      <button
        className="btn btn-sm"
        onClick={() => {
          setReview((prior) => (prior && prior.id === draft?.id ? prior : draft));
          setShowOptions(false);
          setOpen(true);
        }}
        aria-expanded={open}
      >
        <FiCode />{' '}
        {shortcutLabel(draft, row)}
      </button>
      <Offcanvas
        data-bs-theme={theme}
        placement="end"
        show={open}
        onHide={() => setOpen(false)}
        aria-labelledby="chat-code-title"
        style={{ width: 'min(' + size.width + 'px, 100vw)' }}
        className="code-sheet"
      >
        <Offcanvas.Header closeButton>
          <Offcanvas.Title id="chat-code-title">
            <FiCode aria-hidden="true" />
            {review && submitted !== review.id ? 'Review coding task' : panelTitle}
          </Offcanvas.Title>
          {caps.chatDelegation && (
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
                GAIA can draft a task when you ask for repository work. You decide when to start.
              </small>
            </div>
          )}
          <Suspense fallback={<output className="d-block">Loading Code…</output>}>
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
          </Suspense>
        </Offcanvas.Body>
        <CodePanelResize {...size} />
      </Offcanvas>
    </div>
  );
}
