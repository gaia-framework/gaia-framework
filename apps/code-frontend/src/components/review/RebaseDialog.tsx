import { useState, useEffect, useRef } from 'react';
import type { CodeClient, CodeSession, RebasePlan } from '@gaia-framework/code-preview-client';
import { FiGitBranch, FiX } from 'react-icons/fi';
import './merge.css';

type Decisions = Record<string, 'task' | 'target'>;

export function RebaseDialog({
  api,
  session,
  saved,
}: Readonly<{
  api: CodeClient;
  session: CodeSession;
  saved: (task: CodeSession) => void;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<RebasePlan>();
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Decisions>({});
  const [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState(session.version);
  const unchanged = snapshot === session.version;
  const resolved = Object.keys(choices).length;
  const opened = useRef(0);

  useEffect(
    () => () => {
      opened.current++;
    },
    [],
  );
  async function open() {
    setSnapshot(session.version);
    setChoices({});
    setPlan(undefined);
    setError('');
    const generation = ++opened.current;
    dialog.current?.showModal();
    try {
      const result = await api.rebase(session.id);
      if (generation === opened.current && 'head' in result) setPlan(result);
    } catch {
      if (generation === opened.current)
        setError('Unable to compare branches. Refresh and check that the task is clean.');
    }
  }

  async function submit() {
    if (!plan || !unchanged || busy || !session.review) return;
    setBusy(true);
    try {
      const { head, base, target } = plan;
      const result = await api.rebase(session.id, {
        head,
        base,
        target,
        apply: plan.ready,
        choices: Object.entries(choices).map(([id, side]) => ({ id, side })),
        version: snapshot,
        revision: session.review.revision,
        requestId: crypto.randomUUID(),
      });
      if ('head' in result) setPlan(result);
      else {
        saved(result);
        dialog.current?.close();
      }
    } catch {
      setError('Could not confirm the rebase. Refresh the task before continuing.');
    } finally {
      setBusy(false);
    }
  }

  const previewContent = () => {
    if (!unchanged || error) {
      return (
        <p role="alert">{error || 'Task changed. Reopen the preview.'}</p>
      );
    }
    if (!plan) {
      return (
        <p><output>Comparing commits…</output></p>
      );
    }
    if (plan.target === plan.base) {
      return (
        <p>The task is up to date with its base branch.</p>
      );
    }
    const actionLabel = () => {
      if (busy) return 'Working…';
      if (plan.ready) return 'Apply rebase';
      return 'Preview resolution';
    };

    return (
      <>
        <p>
          Replay {plan.commits} {plan.commits === 1 ? 'commit' : 'commits'} onto{' '}
          <code>{plan.target.slice(0, 10)}</code>. This rewrites only the unpublished task branch and
          clears its check results.
        </p>
        {plan.conflicts.map((c) => {
          const changeLabel = () => {
            if (c.kind === 'rename') return 'Rename';
            if (c.kind === 'binary') return 'Binary file';
            return 'File';
          };

          return (
          <fieldset key={c.id} disabled={busy}>
            <legend>
              {changeLabel()} conflict
            </legend>
            {c.paths.map((path) => (
              <code key={path}>{path}</code>
            ))}
            {(['task', 'target'] as const).map((side) => (
              <label key={side}>
                <input
                  type="radio"
                  checked={choices[c.id] === side}
                  name={c.id}
                  onChange={() => setChoices({ ...choices, [c.id]: side })}
                />
                {side === 'task' ? 'Keep the entire task version' : 'Keep the entire upstream version'}
              </label>
            ))}
          </fieldset>
        );
        })}
        {plan.ready && (
          <p><output>
            Ready to apply.{' '}
            {resolved > 0 && `${resolved} ${resolved === 1 ? 'conflict' : 'conflicts'} resolved. `}
            Nothing will be pushed.
          </output></p>
        )}
        <div className="merge-actions">
          {resolved > 0 && (
            <button disabled={busy} onClick={() => void open()}>
              Reset choices
            </button>
          )}
          <button
            className="primary"
            disabled={busy || !plan.conflicts.every((c) => choices[c.id])}
            onClick={submit}
          >
            {actionLabel()}
          </button>
        </div>
      </>
    );
  };

  return (
    <>
      <button type="button" onClick={open}>
        <FiGitBranch /> Rebase
      </button>
      <dialog
        className="merge-view replay-view"
        ref={dialog}
        aria-labelledby="replay-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <div className="merge-header">
          <h2 id="replay-title">Rebase task branch</h2>
          <button
            type="button"
            aria-label="Close rebase"
            onClick={() => dialog.current?.close()}
            disabled={busy}
          >
            <FiX />
          </button>
        </div>
        <div className="replay-body">
          {previewContent()}
        </div>
      </dialog>
    </>
  );
}
