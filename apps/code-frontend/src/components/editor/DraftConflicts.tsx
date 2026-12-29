import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useRef, useState } from 'react';
import { FiCopy, FiX } from 'react-icons/fi';
import type { DraftConflict } from '../../state/tabDraft';
import '../review/merge.css';

function CompareDraft({ file }: { file: DraftConflict }) {
  const [feedback, notify] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(file.draft);
      notify('Draft copied.');
    } catch {
      notify('Select and copy the text under Tab draft.');
    }
  }

  return (
    <>
      <div className="merge-pair draft-pair">
        <section>
          <b>Tab draft</b>
          <pre ref={scrollRegion} role="region" aria-label="Tab draft">
            {file.draft}
          </pre>
        </section>
        <section>
          <b>Checkout at recovery</b>
          <pre ref={scrollRegion} role="region" aria-label="Checkout at recovery">
            {file.current}
          </pre>
        </section>
      </div>
      <div className="merge-actions">
        <button className="primary" onClick={copy}>
          <FiCopy /> Copy draft
        </button>
        {feedback && <small role="status">{feedback}</small>}
      </div>
    </>
  );
}

export function DraftConflicts({ files }: { files: DraftConflict[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, select] = useState(files[0].path);
  const file = files.find((item) => item.path === path) ?? files[0];

  return (
    <>
      <button onClick={() => dialog.current?.showModal()}>Review conflicts ({files.length})</button>
      <dialog ref={dialog} className="merge-view" aria-labelledby="draft-title">
        <div className="merge-header">
          <h2 id="draft-title">Draft conflicts</h2>
          <button aria-label="Close draft conflicts" onClick={() => dialog.current?.close()}>
            <FiX />
          </button>
        </div>
        <div className="merge-body">
          <small>
            These files changed since you kept the draft. Copy any edits you need before replacing or
            discarding the tab copy. Both versions are read-only here.
          </small>
          <select aria-label="Conflicting file" value={file.path} onChange={(e) => select(e.target.value)}>
            {files.map(({ path }) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
          <CompareDraft file={file} key={file.path} />
        </div>
      </dialog>
    </>
  );
}
