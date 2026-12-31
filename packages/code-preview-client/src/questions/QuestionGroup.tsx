import { useScrollRegion } from '../accessibility/scrollRegion';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CodeClient, GroupAnswer, QuestionItem } from '../CodeClient';
import { answersFor, differsFromVoice, readDrafts, saveDrafts, spoken, type Draft, type Drafts } from './answers';
import './questions.css';

type Props = {
  api: CodeClient;
  id: string;
  groupId: string;
  items: QuestionItem[];
  hidden?: boolean;
  alternate?: ReactNode;
  callMount?: (node: HTMLDivElement | null) => void;
  refresh: () => void;
};

function submitHint(voiceEnabled: boolean, drafts: Drafts, alternate: ReactNode) {
  if (voiceEnabled && Object.keys(drafts).length)
    return 'Use Submit all to include your typed edits. Voice sends only spoken answers.';
  return alternate
    ? 'Submit all sends your answers. The approval stays separate.'
    : 'Submit all sends these responses together.';
}

function replyLabel(reply?: GroupAnswer) {
  if (!reply) return 'Needs an answer';
  return 'skip' in reply ? 'Skipped' : reply.answer;
}

type AnswerProps = {
  promptId: string;
  pending: boolean;
  drafts: Drafts;
};

function AnswerReview({
  items, answers, drafts, promptId, remaining, pending, voiceEnabled, alternate, navigate,
}: Readonly<AnswerProps & {
  items: QuestionItem[];
  answers: (GroupAnswer | undefined)[];
  remaining: number;
  voiceEnabled: boolean;
  alternate: ReactNode;
  navigate: (to: number, fromReview: boolean) => void;
}>) {
  const firstMissing = answers.indexOf(undefined);
  return (
    <>
      {firstMissing >= 0 ? (
        <button
          type="button"
          className="group-missing"
          disabled={pending}
          onClick={() => navigate(firstMissing, true)}
        >
          <span>{remaining === 1 ? '1 question left' : `${remaining} questions left`}</span>
          <span>Go to question {firstMissing + 1} →</span>
        </button>
      ) : (
        <small>
          {submitHint(voiceEnabled, drafts, alternate)}
        </small>
      )}
      {items.map((question, i) => {
        const { id, text } = question;
        const reply = answers[i];
        const description = `${promptId}-answer-${i}`;
        return (
          <button
            type="button"
            key={id}
            disabled={pending}
            className="group-review"
            aria-label={`Edit question ${i + 1}: ${text}`}
            aria-describedby={description}
            onClick={() => navigate(i, true)}
          >
            <span>
              {i + 1}. {text}
            </span>
            <span aria-hidden="true">Edit</span>
            <span
              id={description}
              className={!reply || 'skip' in reply ? 'group-placeholder' : undefined}
            >
              {replyLabel(reply)}
              {differsFromVoice(question, drafts) && (
                <small className="group-voice-hint">Voice draft differs. Edit to compare.</small>
              )}
            </span>
          </button>
        );
      })}
    </>
  );
}

function ReplyEditor({
  item, index, current, drafts, promptId, pending, advance, change,
}: Readonly<AnswerProps & {
  item: QuestionItem;
  index: number;
  current: Draft;
  advance: () => void;
  change: (value?: Draft) => void;
}>) {
  const voice = item.draft || item.skipped;
  const conflict = differsFromVoice(item, drafts);
  return (
    <>
      <div className="question-text" id={promptId}>
        {item.text}
      </div>
      {item.options.length > 0 && (
        <div className="ops question-options">
          {item.options.map((label) => (
            <button
              type="button"
              key={label}
              disabled={pending}
              aria-pressed={!current.skip && current.value === label}
              onClick={() => change({ value: label, skip: false })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {current.skip ? (
        <div className="group-skip">
          Skipped{' '}
          <button type="button" onClick={() => change({ ...current, skip: false })}>
            Undo skip
          </button>
        </div>
      ) : (
        <textarea
          key={item.id}
          rows={1}
          aria-describedby={promptId}
          aria-label={`Reply to question ${index + 1}`}
          placeholder="Write your answer…"
          maxLength={4000}
          value={current.value}
          onChange={(event) => change({ value: event.target.value, skip: false })}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.repeat) return;
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            advance();
          }}
        />
      )}
      {voice && !drafts[item.id] && <small>Saved by voice · You can edit before sending.</small>}
      {conflict && (
        <div className="group-conflict">
          Voice draft · {item.skipped ? 'Skipped' : item.draft}
          <button type="button" onClick={() => change()}>
            Use voice draft
          </button>
        </div>
      )}
    </>
  );
}

export function QuestionGroup({ api, id, groupId, items, hidden, alternate, refresh, callMount }: Readonly<Props>) {
  const key = id + ':' + groupId;
  const [drafts, setDrafts] = useState(() => readDrafts(key, items));
  const [index, setIndex] = useState(() => {
    const open = answersFor(items, drafts).indexOf(undefined);
    return open < 0 ? items.length : open;
  });
  const [expanded, setExpanded] = useState(false);
  const [editingReview, setEditingReview] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const content = useRef<HTMLElement>(null);
  const attachContent = useScrollRegion(content);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const focus = useRef(false);
  const promptId = useId();
  const item = items[index];
  const total = items.length;
  const answers = useMemo(() => answersFor(items, drafts), [items, drafts]);
  const remaining = answers.filter((answer) => !answer).length;
  const current = item && (drafts[item.id] ?? spoken(item));
  const voice = item && (item.draft || item.skipped);
  const toReview = editingReview || index === total - 1;
  const previous = useRef(items);

  // Follow a spoken answer while the user is listening. Never move a focused
  // editor or navigate away from a local reply they might still be composing.
  useLayoutEffect(() => {
    const before = previous.current[index];
    previous.current = items;
    if (
      !callMount ||
      hidden ||
      !voice ||
      !before ||
      before.draft ||
      before.skipped ||
      !item ||
      drafts[item.id] ||
      content.current?.querySelector('textarea:focus')
    )
      return;
    const next = answers.findIndex((answer, i) => !answer && i > index);
    const open = next < 0 ? answers.indexOf(undefined) : next;
    setIndex(open < 0 ? total : open);
  }, [items, callMount, hidden, voice, index, item, drafts, answers, total]);

  useLayoutEffect(() => {
    if (hidden) {
      setExpanded(false);
      return;
    }
    if (expanded && !dialog.current?.open) dialog.current?.showModal();
    if (content.current) content.current.scrollTop = 0;
    if (focus.current) {
      content.current?.focus({ preventScroll: true });
      focus.current = false;
    }
  }, [hidden, expanded, index, error]);

  function navigate(to: number, fromReview = false) {
    focus.current = to !== index;
    setEditingReview(fromReview);
    setIndex(to);
    setError('');
  }

  function advance() {
    navigate(toReview ? total : index + 1);
  }

  function change(value?: Draft) {
    const next = { ...drafts };
    if (value) next[item.id] = value;
    else delete next[item.id];
    setDrafts(next);
    saveDrafts(key, next);
    setError('');
  }

  async function send() {
    if (item || hidden || pending || answers.some((answer) => !answer)) return;
    setPending(true);
    setError('');
    try {
      await api.answerGroup(
        id,
        groupId,
        answers.filter((answer) => answer !== undefined),
      );
      saveDrafts(key);
    } catch {
      setError('Could not confirm submission. Your drafts are saved. Check the task before retrying.');
      setPending(false);
    } finally {
      refresh();
    }
  }

  const form = (
    <section className="agent-question question-group" hidden={hidden} aria-label="Questions from GAIA">
      <div className="group-toolbar">
        <strong aria-live="polite">
          {item ? (
            <>
              <span className="group-label">Question </span>
              {index + 1} of {total}
            </>
          ) : (
            <>
              Review<span className="group-label"> answers</span>
            </>
          )}
        </strong>
        {alternate}
        <button
          ref={opener}
          type="button"
          aria-label={expanded ? 'Close expanded questions' : 'Expand questions'}
          title={expanded ? 'Close' : 'Expand'}
          onClick={() => {
            if (expanded) dialog.current?.close();
            else {
              focus.current = true;
              setExpanded(true);
            }
          }}
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={expanded ? 'M6 6l12 12M6 18L18 6' : 'M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7'} />
          </svg>
        </button>
      </div>
      <section
        className="group-body"
        ref={attachContent}
        aria-label={item ? `Question ${index + 1} of ${total}` : 'Review all answers'}
        aria-describedby={item ? promptId : undefined}
      >
        {error && <div role="alert">{error}</div>}
        {item ? (
          <ReplyEditor
            item={item}
            index={index}
            current={current}
            drafts={drafts}
            promptId={promptId}
            pending={pending}
            advance={advance}
            change={change}
          />
        ) : (
          <AnswerReview
            items={items}
            answers={answers}
            drafts={drafts}
            promptId={promptId}
            remaining={remaining}
            pending={pending}
            voiceEnabled={!!callMount}
            alternate={alternate}
            navigate={navigate}
          />
        )}
      </section>
      <div className="group-footer">
        <button type="button" disabled={pending || !index} onClick={() => navigate(index - 1)}>
          Back
        </button>
        {item && !current.skip && (
          <button
            type="button"
            onClick={() => {
              change({ ...current, skip: true });
              advance();
            }}
          >
            Skip
          </button>
        )}
        {item ? (
          <button
            type="button"
            className="group-primary"
            title="Ctrl or ⌘ + Enter"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            onClick={advance}
          >
            {toReview ? 'Review' : 'Next'}
          </button>
        ) : (
          <button
            type="button"
            className="group-primary"
            disabled={pending || remaining > 0}
            onClick={() => void send()}
          >
            {pending ? 'Sending…' : 'Submit all'}
          </button>
        )}
      </div>
    </section>
  );

  if (!expanded || hidden) return form;
  return (
    <dialog
      className="question-dialog group-dialog"
      aria-label="Full questions"
      ref={dialog}
      onClose={() => {
        setExpanded(false);
        requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
      }}
    >
      {callMount && <div ref={callMount} />}
      {form}
    </dialog>
  );
}
