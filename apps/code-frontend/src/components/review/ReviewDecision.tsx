import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useEffect, useRef, useState } from 'react';
import type { CodeSession, CodeClient, CodeEvidence } from '@gaia-framework/code-preview-client';

type Props = {
  api: CodeClient;
  selected: CodeSession;
  version?: number;
  action: string;
  busy: boolean;
  error: string;
  body: string;
  note: (v: string) => void;
  close: () => void;
  submit: () => void;
  draft?: { path: string };
  locationHint?: { path: string; line?: number };
};

export function ReviewDecision({
  api,
  selected,
  version,
  action,
  busy,
  error,
  body,
  note,
  close,
  submit,
  draft,
  locationHint,
}: Readonly<Props>) {
  const { review, id } = selected;
  const [failure, setFailure] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!action || !dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    message.current?.focus();
  }, [action]);

  const [preview, setPreview] = useState<CodeEvidence>();
  useEffect(() => {
    setFailure('');
    setPreview(undefined);
    if (action !== 'restore' || !body) return;
    let current = true;
    api
      .preview(id, body)
      .then((r) => {
        if (current) setPreview(r);
      })
      .catch(() => {
        if (current) setFailure('Could not load the checkpoint comparison.');
      });
    return () => {
      current = false;
    };
  }, [id, action, body, api]);

  const invalid =
    busy ||
    version !== selected.version ||
    (action === 'restore' &&
      (!preview || preview.truncated || preview.revision !== body || preview.base !== review?.revision)) ||
    (!['push', 'delete'].includes(action) && !body.trim());
  const decisionDetails = () => {
    if (action === 'delete') {
      return (
        <p>Remove {draft?.path} from this checkout? Review any unsaved edits first.</p>
      );
    }
    if (action === 'restore') {
      return (
        <>
          <p>Replace the working files with this checkpoint and invalidate current checks.</p>
          <select aria-label="Checkpoint" value={body} onChange={(e) => note(e.target.value)}>
            <option value="">Choose a checkpoint</option>
            {selected.checkpoints
              ?.filter((t) => t !== review?.revision)
              .map((t) => (
                <option key={t} value={t}>
                  {t.slice(0, 12)}
                </option>
              ))}
          </select>
          {preview && (
            <>
              <strong>
                {preview.files?.length} affected {preview.files?.length === 1 ? 'file' : 'files'}{' '}
                {preview.truncated ? '· Incomplete preview' : ''}
              </strong>
              <section aria-label="Changes to restore">
                <pre ref={scrollRegion} aria-label="Changes to restore">{preview.diff || 'No changes'}</pre>
              </section>
            </>
          )}
        </>
      );
    }
    if (action === 'push') return null;
    return (
      <textarea
        ref={message}
        value={body}
        onChange={(e) => note(e.target.value)}
        placeholder={action === 'comment' ? 'Review comment' : 'Commit message'}
        aria-label={action === 'comment' ? 'Review comment' : 'Commit message'}
      />
    );
  };

  return (
    <dialog
      ref={dialog}
      className="approval"
      aria-label="Confirm workspace action"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        className="decision"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) submit();
        }}
      >
        {version !== selected.version && (
          <p role="alert">Session changed. Cancel and review the latest version.</p>
        )}
        <h2>
          {action === 'comment' ? 'Add note' : action[0].toUpperCase() + action.slice(1)} · {selected.repository}
        </h2>
        <p>{action === 'push' ? selected.destination : selected.branch}</p>
        <p>{action === 'push' ? selected.commitSha : review?.revision}</p>
        {action === 'comment' && <small>Saved with this review in GAIA. It won’t be posted to GitHub.</small>}
        {action === 'comment' && locationHint && (
          <strong>
            {locationHint.path}
            {locationHint.line ? ' · Line ' + locationHint.line : ''}
          </strong>
        )}
        {action === 'commit' && (
          <small>
            Commits all reviewed files. If you staged only part of the changes, stage the rest or unstage them
            first.
          </small>
        )}
        {decisionDetails()}
        {(error || failure) && <p role="alert">{error || failure}</p>}
        <div className="ops">
          <button type="button" disabled={busy} onClick={() => close()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={invalid}>
            {action === 'comment' ? 'Save note' : 'Confirm ' + action}
          </button>
        </div>
      </form>
    </dialog>
  );
}
