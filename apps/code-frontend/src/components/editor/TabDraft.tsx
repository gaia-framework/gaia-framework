import { useState } from 'react';
import type { CodeClient } from '@gaia-framework/code-preview-client';
import { modified, type EditBuffer } from '../../state/drafts';
import { discardTabEdit, hasTabEdit, readEdits, stashEdits, type DraftConflict } from '../../state/tabDraft';
import { DraftConflicts } from './DraftConflicts';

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

// An unavailable file read alone cannot establish that a new path is still free.
async function available(api: CodeClient, id: string, path: string) {
  let cursor: string | undefined;
  do {
    const page = await api.filePage(id, path, cursor);
    if (page.files.includes(path)) return false;
    cursor = page.next;
  } while (cursor);
  return true;
}

export function TabDraft({ api, scope, target, id, ready, buffers, restore, working }: Readonly<Props>) {
  const [message, setMessage] = useState('');
  const [conflicts, setConflicts] = useState<DraftConflict[]>([]);
  const [held, setHeld] = useState(() => hasTabEdit(sessionStorage, id));
  const changed = buffers.some(modified);
  const context = { scope, target, id };
  if (!held && (!changed || !crypto.subtle)) return null;

  async function save() {
    if (held && !window.confirm('Replace the previous tab copy, including any unresolved drafts?')) return;
    working(true);
    try {
      await stashEdits(sessionStorage, context, buffers);
      setConflicts([]);
      setHeld(true);
      setMessage('Copy kept for reloads in this tab until you disconnect.');
    } catch {
      setMessage('Could not keep this draft in the tab. Copy your changes before reloading.');
    } finally {
      working(false);
    }
  }

  async function recover() {
    if (changed) return;
    working(true);
    try {
      const { edits, saved, skipped, conflicts } = await readEdits(
        sessionStorage,
        context,
        (path) => api.file(id, path),
        (path) => available(api, id, path),
      );
      setConflicts(conflicts);
      if (edits.length) {
        const replaced = new Set(edits.map(({ file }) => file.path));
        restore([...edits, ...buffers.filter(({ file }) => !replaced.has(file.path))]);
      }
      const summary = [`Restored ${edits.length}.`];
      if (saved) summary.push(`${saved} already saved.`);
      if (conflicts.length) summary.push(`${conflicts.length} changed elsewhere.`);
      if (skipped) summary.push(`${skipped} unavailable. The tab copy is intact.`);
      setMessage(summary.join(' '));
    } catch {
      setMessage('Could not verify the original files. Your tab draft is still here.');
    } finally {
      working(false);
    }
  }

  return (
    <div className="ops tab-draft">
      {changed && (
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
      {!!conflicts.length && <DraftConflicts files={conflicts} />}
      {held && (
        <button
          disabled={!ready}
          onClick={() => {
            if (!window.confirm('Delete the saved copy for this task? Open files will stay as they are.'))
              return;
            discardTabEdit(sessionStorage, id);
            setConflicts([]);
            setHeld(false);
            setMessage('Tab draft removed.');
          }}
        >
          Discard tab draft
        </button>
      )}
      {message && <small><output>{message}</output></small>}
    </div>
  );
}
