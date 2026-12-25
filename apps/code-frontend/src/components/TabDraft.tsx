import { useState } from 'react';
import type { CodeClient } from '@gaia-framework/code-preview-client';
import type { EditBuffer } from '../drafts';
import { discardTabEdit, hasTabEdit, readEdits, stashEdits } from '../tabDraft';

type Props = {
  api: CodeClient;
  scope: string;
  target: string;
  id: string;
  ready: boolean;
  buffers: EditBuffer[];
  restore: (edits: EditBuffer[]) => void;
  working: (value: boolean) => void;
};

export function TabDraft({ api, scope, target, id, ready, buffers, restore, working }: Props) {
  const [message, notify] = useState('');
  const [held, setHeld] = useState(() => hasTabEdit(sessionStorage, id));
  const changed = buffers.some(({ file, value }) => file.content !== value || file.revision === 'new');
  const existing = buffers.every(({ file }) => file.revision !== 'new');
  const context = { scope, target, id };
  if (!held && (!changed || !existing || !crypto.subtle)) return null;

  async function save() {
    if (held && !window.confirm('Replace the previous draft for this task in this tab?')) return;
    working(true);
    try {
      await stashEdits(sessionStorage, context, buffers);
      setHeld(true);
      notify('Copy kept for reloads in this tab until you disconnect.');
    } catch {
      notify('Could not keep this draft in the tab. Copy your changes before reloading.');
    } finally {
      working(false);
    }
  }

  async function recover() {
    if (changed) return;
    working(true);
    try {
      const edits = await readEdits(sessionStorage, context, (path) => api.file(id, path));
      const replaced = new Set(edits.map(({ file }) => file.path));
      restore([...edits, ...buffers.filter(({ file }) => !replaced.has(file.path))]);
      notify('Restored in the editor. Review before saving.');
    } catch {
      notify('Could not verify the original files. Your tab draft is still here.');
    } finally {
      working(false);
    }
  }

  return (
    <div className="ops tab-draft">
      {changed && existing && (
        <button
          disabled={!ready}
          onClick={save}
          title="Keep a copy of edited files through reloads in this tab"
        >
          {held ? 'Update tab draft' : 'Keep draft in tab'}
        </button>
      )}
      {held && !changed && (
        <button disabled={!ready} onClick={recover}>
          Restore tab draft
        </button>
      )}
      {held && (
        <button
          disabled={!ready}
          onClick={() => {
            if (!window.confirm('Delete the saved copy for this task? Open files will stay as they are.'))
              return;
            discardTabEdit(sessionStorage, id);
            setHeld(false);
            notify('Tab draft removed.');
          }}
        >
          Discard tab draft
        </button>
      )}
      {message && <small role="status">{message}</small>}
    </div>
  );
}
