import { useState } from 'react';
import type { CodeClient, CodeSummary } from './CodeClient';

type Props = {
  api: CodeClient;
  id: string;
  question: NonNullable<CodeSummary['question']>;
  refresh: () => void;
  icon?: React.ReactNode;
};

export function QuestionCard({ api, id, question, refresh, icon }: Props) {
  const [value, edit] = useState('');
  const [pending, lock] = useState(false);
  const [problem, warn] = useState('');

  async function respond(answer: string | null) {
    if (pending || answer === '') return;
    lock(true);
    warn('');
    try {
      await api.answer(id, question.id, answer);
    } catch {
      warn('Could not confirm the reply. Check whether the question is still open.');
      lock(false);
    } finally {
      refresh();
    }
  }

  return (
    <form
      className="agent-question"
      aria-label="Question from GAIA"
      onSubmit={(event) => {
        event.preventDefault();
        void respond(value.trim());
      }}
    >
      <strong className="ops">{icon} Question</strong>
      <div aria-live="polite">{question.text}</div>
      {question.options.length > 0 && (
        <div className="ops">
          {question.options.map((label) => (
            <button
              key={label}
              type="button"
              aria-pressed={value === label}
              disabled={pending}
              onClick={() => edit(label)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="ops">
        <input
          aria-label="Reply to GAIA"
          placeholder="Reply…"
          maxLength={4000}
          disabled={pending}
          value={value}
          onChange={(event) => edit(event.target.value)}
        />
        <button type="button" disabled={pending} onClick={() => void respond(null)}>
          Skip
        </button>
        <button className="primary" disabled={pending || !value.trim()}>
          Send
        </button>
      </div>
      <small>Replies received after the task finishes start a follow-up.</small>
      {problem && <div role="alert">{problem}</div>}
    </form>
  );
}
