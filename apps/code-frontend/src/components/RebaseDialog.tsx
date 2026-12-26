import { useState, useEffect, useRef } from 'react';
import type { CodeClient, CodeSession, RebasePlan } from '@gaia-framework/code-preview-client';
import { FiGitBranch, FiX } from 'react-icons/fi';
import './merge.css';

type Decisions = Record<string, 'task' | 'target'>;

export function RebaseDialog({
  api,
  session,
  saved,
}: {
  api: CodeClient;
  session: CodeSession;
  saved: (task: CodeSession) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, preview] = useState<RebasePlan>();
  const [busy, working] = useState(false);
  const [choices, pick] = useState<Decisions>({});
  const [error, warn] = useState('');
  const [snapshot, hold] = useState(session.version);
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
    hold(session.version);
    pick({});
    preview(undefined);
    warn('');
    const generation = ++opened.current;
    dialog.current?.showModal();
    try {
      const result = await api.rebase(session.id);
      if (generation === opened.current && 'head' in result) preview(result);
    } catch {
      if (generation === opened.current)
        warn('Unable to compare branches. Refresh and check that the task is clean.');
    }
  }

  async function submit() {
    if (!plan || !unchanged || busy || !session.review) return;
    working(true);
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
      if ('head' in result) preview(result);
      else {
        saved(result);
        dialog.current?.close();
      }
    } catch {
      warn('Could not confirm the rebase. Refresh the task before continuing.');
    } finally {
      working(false);
    }
  }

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
          {!unchanged || error ? (
            <p role="alert">{error || 'Task changed. Reopen the preview.'}</p>
          ) : !plan ? (
            <p role="status">Comparing commits…</p>
          ) : plan.target === plan.base ? (
            <p>The task is up to date with its base branch.</p>
          ) : (
            <>
              <p>
                Replay {plan.commits} {plan.commits === 1 ? 'commit' : 'commits'} onto{' '}
                <code>{plan.target.slice(0, 10)}</code>. This rewrites only the unpublished task branch and
                clears its check results.
              </p>
              {plan.conflicts.map((c) => (
                <fieldset key={c.id} disabled={busy}>
                  <legend>
                    {c.kind === 'rename' ? 'Rename' : c.kind === 'binary' ? 'Binary file' : 'File'} conflict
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
                        onChange={() => pick({ ...choices, [c.id]: side })}
                      />
                      {side === 'task' ? 'Keep the entire task version' : 'Keep the entire upstream version'}
                    </label>
                  ))}
                </fieldset>
              ))}
              {plan.ready && (
                <p role="status">
                  Ready to apply.{' '}
                  {resolved > 0 && `${resolved} ${resolved === 1 ? 'conflict' : 'conflicts'} resolved. `}
                  Nothing will be pushed.
                </p>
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
                  {busy ? 'Working…' : plan.ready ? 'Apply rebase' : 'Preview resolution'}
                </button>
              </div>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
