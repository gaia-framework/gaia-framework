import { useScrollRegion } from '../accessibility/scrollRegion';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CodeClient, QuestionItem } from '../CodeClient';
import { answersFor, differsFromVoice, readDrafts, saveDrafts, spoken, type Draft } from './answers';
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

export function QuestionGroup({ api, id, groupId, items, hidden, alternate, refresh, callMount }: Props) {
  const key = id + ':' + groupId;
  const [drafts, edit] = useState(() => readDrafts(key, items));
  const [index, select] = useState(() => {
    const open = answersFor(items, drafts).indexOf(undefined);
    return open < 0 ? items.length : open;
  });
  const [expanded, expand] = useState(false);
  const [editingReview, setEditingReview] = useState(false);
  const [pending, lock] = useState(false);
  const [error, warn] = useState('');
  const content = useRef<HTMLDivElement>(null);
  const attachContent = useScrollRegion(content);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const focus = useRef(false);
  const promptId = useId();
  const item = items[index];
  const total = items.length;
  const answers = useMemo(() => answersFor(items, drafts), [items, drafts]);
  const remaining = answers.filter((answer) => !answer).length;
  const firstMissing = answers.indexOf(undefined);
  const current = item && (drafts[item.id] ?? spoken(item));
  const voice = item && (item.draft || item.skipped);
  const conflict = item && differsFromVoice(item, drafts);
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
    select(open < 0 ? total : open);
  }, [items, callMount, hidden, voice, index, item, drafts, answers, total]);

  useLayoutEffect(() => {
    if (hidden) {
      expand(false);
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
    select(to);
    warn('');
  }

  function advance() {
    navigate(toReview ? total : index + 1);
  }

  function change(value?: Draft) {
    const next = { ...drafts };
    if (value) next[item.id] = value;
    else delete next[item.id];
    edit(next);
    saveDrafts(key, next);
    warn('');
  }

  async function send() {
    if (item || hidden || pending || answers.some((answer) => !answer)) return;
    lock(true);
    warn('');
    try {
      await api.answerGroup(
        id,
        groupId,
        answers.filter((answer) => answer !== undefined),
      );
      saveDrafts(key);
    } catch {
      warn('Could not confirm submission. Your drafts are saved. Check the task before retrying.');
      lock(false);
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
              expand(true);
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
      <div
        className="group-body"
        ref={attachContent}
        role="region"
        aria-label={item ? `Question ${index + 1} of ${total}` : 'Review all answers'}
        aria-describedby={item ? promptId : undefined}
      >
        {error && <div role="alert">{error}</div>}
        {item ? (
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
        ) : (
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
                {callMount && Object.keys(drafts).length
                  ? 'Use Submit all to include your typed edits. Voice sends only spoken answers.'
                  : alternate
                    ? 'Submit all sends your answers. The approval stays separate.'
                    : 'Submit all sends these responses together.'}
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
                    {!reply ? 'Needs an answer' : 'skip' in reply ? 'Skipped' : reply.answer}
                    {differsFromVoice(question, drafts) && (
                      <small className="group-voice-hint">Voice draft differs. Edit to compare.</small>
                    )}
                  </span>
                </button>
              );
            })}
          </>
        )}
      </div>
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
        expand(false);
        requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
      }}
    >
      {callMount && <div ref={callMount} />}
      {form}
    </dialog>
  );
}
