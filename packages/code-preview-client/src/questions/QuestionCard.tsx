import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSummary } from '../CodeClient';
import { useScrollRegion } from '../accessibility/scrollRegion';
import { QuestionGroup } from './QuestionGroup';

type Props = {
  api: CodeClient;
  id: string;
  question: NonNullable<CodeSummary['question']>;
  refresh: () => void;
  icon?: React.ReactNode;
  hidden?: boolean;
  alternate?: React.ReactNode;
  callMount?: (node: HTMLDivElement | null) => void;
};

export function QuestionCard(props: Props) {
  const { question } = props;
  return question.items?.length ? (
    <QuestionGroup {...props} items={question.items} groupId={question.id} />
  ) : (
    <SingleQuestion {...props} />
  );
}

function SingleQuestion({ api, id, question, refresh, icon, hidden, alternate, callMount }: Readonly<Props>) {
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  const [overflow, setOverflow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const promptId = useId();
  const content = useRef<HTMLElement>(null);
  const attachContent = useScrollRegion(content);
  const expandButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    if (hidden) {
      setExpanded(false);
      return;
    }
    if (expanded) {
      dialog.current?.showModal();
      content.current?.focus({ preventScroll: true });
      return;
    }
    if (restoreFocus.current) {
      expandButton.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }

    const view = content.current;
    if (!view || typeof ResizeObserver === 'undefined') return;
    const measure = () => setOverflow(view.scrollHeight > view.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    for (const child of view.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [hidden, expanded, question.text, question.options.length]);

  async function respond(answer: string | null) {
    if (hidden || pending || answer === '') return;
    setPending(true);
    setProblem('');
    try {
      await api.answer(id, question.id, answer);
    } catch {
      setProblem('Could not confirm the reply. Check whether the question is still open.');
      setPending(false);
    } finally {
      refresh();
    }
  }

  const form = (
    <form
      className="agent-question"
      hidden={hidden}
      aria-label="Question from GAIA"
      onSubmit={(event) => {
        event.preventDefault();
        void respond(value.trim());
      }}
    >
      <div className="question-label">
        {icon}
        <strong>Question</strong>
        {alternate}
        {(expanded || overflow) && (
          <button
            type="button"
            className="question-expand"
            ref={expandButton}
            aria-haspopup={expanded ? undefined : 'dialog'}
            aria-label={expanded ? 'Close expanded question' : 'Expand full question'}
            onClick={() => {
              if (expanded) dialog.current?.close();
              else setExpanded(true);
            }}
          >
            {expanded ? 'Close' : 'Expand'}
          </button>
        )}
      </div>
      <section
        className="question-content"
        ref={attachContent}
        aria-label={expanded || overflow ? 'Question and suggested answers' : undefined}
      >
        <div className="question-text" aria-live="polite" id={promptId}>
          {question.text}
        </div>
        {question.options.length > 0 && (
          <div className="ops question-options">
            {question.options.map((label) => (
              <button
                key={label}
                type="button"
                aria-pressed={value === label}
                disabled={pending}
                onClick={() => setValue(label)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </section>
      <div className="ops question-reply">
        <input
          aria-label="Reply to GAIA"
          aria-describedby={promptId}
          placeholder="Reply…"
          maxLength={4000}
          disabled={pending}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="button" disabled={pending} onClick={() => void respond(null)}>
          Skip
        </button>
        <button type="submit" className="primary" aria-label="Send" title="Send reply" disabled={pending || !value.trim()}>
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 20V4m-7 7 7-7 7 7" />
          </svg>
        </button>
      </div>
      <small className="question-note">
        {alternate
          ? 'Replying won’t approve the action.'
          : 'If the task finishes first, your reply starts a follow-up.'}
      </small>
      {problem && <div role="alert">{problem}</div>}
    </form>
  );

  if (!expanded || hidden) return form;
  return (
    <dialog
      ref={dialog}
      aria-label="Full question"
      className="question-dialog"
      onClose={() => {
        restoreFocus.current = true;
        setExpanded(false);
      }}
    >
      {callMount && <div ref={callMount} />}
      {form}
    </dialog>
  );
}
