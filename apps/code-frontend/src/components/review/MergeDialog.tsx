import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import { FiGitMerge, FiX } from 'react-icons/fi';
import './merge.css';

type Preview = Awaited<ReturnType<CodeClient['mergePreview']>>;

type FileData = Awaited<ReturnType<CodeClient['file']>>;

type Props = {
  api: CodeClient;
  id: string;
  version: number;
  file: FileData;
  dismiss: () => void;
  saved: (session: CodeSession, file?: FileData) => void;
};

function firstConflict(value: string) {
  const lines = value.split('\n');
  const start = lines.findIndex((line) => line.trimEnd() === '<<<<<<< Current');
  const base = lines.findIndex((line, i) => i > start && line.trimEnd() === '||||||| Base');
  const split = lines.findIndex((line, i) => i > base && line.trimEnd() === '=======');
  const end = lines.findIndex((line, i) => i > split && line.trimEnd() === '>>>>>>> Incoming');
  if (start < 0 || base <= start || split <= base || end <= split) return;
  const current = lines.slice(start + 1, base),
    incoming = lines.slice(split + 1, end);
  return {
    current,
    incoming,
    base: lines.slice(base + 1, split),
    replace: (choice: string[]) => [...lines.slice(0, start), ...choice, ...lines.slice(end + 1)].join('\n'),
  };
}

export function MergeDialog({ api, id, version, file, dismiss, saved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot] = useState(version);
  const [preview, set] = useState<Preview>();
  const [value, edit] = useState('');
  const [error, warn] = useState('');
  const [busy, working] = useState(false);
  const attempt = useRef<{ value: string; requestId: string } | undefined>(undefined);
  const { path, revision } = file;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const abort = new AbortController();
    void api
      .mergePreview(id, path, abort.signal)
      .then((result) => {
        if (abort.signal.aborted) return;
        if (result.revision !== revision) {
          warn('The file changed. Reopen it before merging.');
          return;
        }
        set(result);
        edit(result.merged);
      })
      .catch(() => {
        if (!abort.signal.aborted)
          warn(
            'Unable to compare. Choose a text file that exists in the base, this task and the target branch.',
          );
      });
    return () => {
      abort.abort();
      element.close();
    };
  }, [api, id, path, revision]);
  const conflict = firstConflict(value);
  const unresolved = /^(?:<{7} Current|\|{7} Base|>{7} Incoming)\r?$/m.test(value);
  function close() {
    if (!busy && (!preview || value === preview.merged || window.confirm('Discard your resolution?')))
      dismiss();
  }
  async function save() {
    if (!preview || busy || unresolved || version !== snapshot) return;
    if (attempt.current?.value !== value) attempt.current = { value, requestId: crypto.randomUUID() };
    working(true);
    warn('');
    try {
      const result = await api.save(id, {
        path,
        revision,
        mergeRevision: preview.mergeRevision,
        version: snapshot,
        content: value,
        requestId: attempt.current.requestId,
      });
      saved(result, await api.file(id, path).catch(() => undefined));
    } catch {
      warn(
        'Save could not be confirmed. Copy your resolution before reopening to compare the latest versions.',
      );
    } finally {
      working(false);
    }
  }
  return (
    <dialog
      className="merge-view"
      ref={dialog}
      aria-labelledby="merge-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="merge-header">
        <h2 id="merge-title">
          <FiGitMerge /> Merge file
        </h2>
        <button aria-label="Close merge" onClick={close} disabled={busy}>
          <FiX />
        </button>
      </div>
      <div className="merge-body">
        <strong>{path}</strong>
        {!preview && !error && <p role="status">Comparing revisions…</p>}
        {preview && (
          <>
            <small>
              Target {preview.mergeRevision.slice(0, 10)} ·{' '}
              {conflict
                ? 'Resolve the next conflict'
                : unresolved
                  ? 'Remove remaining markers'
                  : value === preview.ours
                    ? 'No change to your file'
                    : 'Ready for review'}
            </small>
            <div className="merge-pair">
              <section>
                <b>Current task</b>
                <pre ref={scrollRegion} role="region" aria-label="Current task">
                  {conflict ? conflict.current.join('\n') : preview.ours}
                </pre>
              </section>
              <section>
                <b>Incoming branch</b>
                <pre ref={scrollRegion} role="region" aria-label="Incoming branch">
                  {conflict ? conflict.incoming.join('\n') : preview.theirs}
                </pre>
              </section>
            </div>
            <details>
              <summary>Common base</summary>
              <pre ref={scrollRegion} role="region" aria-label="Common base">
                {conflict ? conflict.base.join('\n') : preview.base}
              </pre>
            </details>
            {conflict && (
              <div className="merge-actions">
                <button disabled={busy} onClick={() => edit(conflict.replace(conflict.current))}>
                  Take current
                </button>
                <button disabled={busy} onClick={() => edit(conflict.replace(conflict.incoming))}>
                  Take incoming
                </button>
                <button
                  disabled={busy}
                  onClick={() => edit(conflict.replace([...conflict.current, ...conflict.incoming]))}
                >
                  Keep both
                </button>
              </div>
            )}
            <label>
              Result
              <textarea
                aria-label="Merge result"
                readOnly={busy}
                value={value}
                onChange={(e) => edit(e.target.value)}
                spellCheck={false}
              />
            </label>
            <small>
              Saving updates this file in the task. Review the diff and rerun checks before committing.
            </small>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {snapshot !== version && (
          <p role="alert">This task changed. Copy your edits and reopen the comparison.</p>
        )}
      </div>
      <div className="merge-actions">
        <button
          disabled={busy || !preview || value === preview.merged}
          onClick={() => preview && edit(preview.merged)}
        >
          Reset
        </button>
        <button
          className="primary"
          disabled={busy || !preview || unresolved || value === preview.ours || snapshot !== version}
          onClick={save}
        >
          {busy ? 'Saving…' : 'Save resolution'}
        </button>
      </div>
    </dialog>
  );
}
