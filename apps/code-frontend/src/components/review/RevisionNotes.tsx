import { useEffect, useState } from 'react';
import { readNote, reviewNoteLimit, validReviewNote, writeNote } from '../../state/reviewNote';

export function RevisionNotes({ id, revision }: Readonly<{ id: string; revision: string }>) {
  const [saved, setSaved] = useState<string>();
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    void readNote(id, revision).then(
      (note) => {
        if (active) setSaved(note);
      },
      () => {
        if (active) setNotice('Cannot load local notes. Check site storage permissions.');
      },
    );
    return () => {
      active = false;
    };
  }, [id, revision]);

  async function save() {
    if (draft === undefined || saving || saved === undefined) return;
    if (draft.length > reviewNoteLimit) {
      setNotice('Shorten the note to 65,536 characters before saving.');
      return;
    }
    if (!validReviewNote(draft)) {
      setNotice('Remove unsupported control characters before saving.');
      return;
    }

    setSaving(true);
    try {
      await writeNote(id, revision, draft);
      setSaved(draft);
      setDraft(undefined);
      setNotice('Saved on this device');
    } catch {
      setNotice('Could not save the note. Check site storage permissions and free space.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="notes">
      <label htmlFor="note">Note for this revision</label>
      <textarea
        id="note"
        value={draft ?? saved ?? ''}
        readOnly={saved === undefined || saving}
        onChange={(event) => {
          setDraft(event.target.value);
          setNotice('');
        }}
        placeholder="Add a private review note…"
        rows={6}
      />
      <button type="button" onClick={save} disabled={saving || draft === undefined || draft === saved}>
        {saving ? 'Saving…' : 'Save locally'}
      </button>{' '}
      <small><output>{notice}</output></small>
    </section>
  );
}
