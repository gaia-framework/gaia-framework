// Notes are private to a revision. Store a bounded text field, never markup
// or an unvalidated object that other browser state could interpret as settings.
export const reviewNoteLimit = 65_536;

function keys(id: string, revision: string) {
  const suffix = encodeURIComponent(id) + '/' + encodeURIComponent(revision);
  return { current: 'code-review-v1/' + suffix, legacy: 'code-review/' + suffix };
}

export function readNote(storage: Storage, id: string, revision: string) {
  const { current, legacy } = keys(id, revision);
  const encoded = storage.getItem(current);
  if (encoded === null) return (storage.getItem(legacy) ?? '').slice(0, reviewNoteLimit);
  if (encoded.length > 6 * reviewNoteLimit + 2) return '';

  try {
    const text: unknown = JSON.parse(encoded);
    return typeof text === 'string' && text.length <= reviewNoteLimit ? text : '';
  } catch {
    return '';
  }
}

export function writeNote(storage: Storage, id: string, revision: string, text: string) {
  if (text.length > reviewNoteLimit) throw new RangeError('Review note is too long');
  const { current, legacy } = keys(id, revision);
  if (text) storage.setItem(current, JSON.stringify(text));
  else storage.removeItem(current);
  storage.removeItem(legacy);
}
