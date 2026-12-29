// Notes are private to a revision. Store a bounded text field, never markup
// or an unvalidated object that other browser state could interpret as settings.
export const reviewNoteLimit = 65_536;

// Keep code snippets, tabs and line breaks intact. Reject binary control
// characters and malformed UTF-16 before a note can be stored or restored.
export function validReviewNote(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    text.length <= reviewNoteLimit &&
    !/(?![\t\r\n])[\p{Cc}\p{Cs}]/u.test(text)
  );
}

function keys(id: string, revision: string) {
  const suffix = encodeURIComponent(id) + '/' + encodeURIComponent(revision);
  return { current: 'code-review-v1/' + suffix, legacy: 'code-review/' + suffix };
}

export function readNote(storage: Storage, id: string, revision: string) {
  const { current, legacy } = keys(id, revision);
  const encoded = storage.getItem(current);
  if (encoded === null) {
    const text = storage.getItem(legacy);
    return validReviewNote(text) ? text : '';
  }
  if (encoded.length > 9 * reviewNoteLimit + 2) return '';

  try {
    const stored: unknown = JSON.parse(encoded);
    if (typeof stored !== 'string') return '';
    const text = decodeURIComponent(stored);
    return validReviewNote(text) ? text : '';
  } catch {
    return '';
  }
}

export function writeNote(storage: Storage, id: string, revision: string, text: string) {
  if (!validReviewNote(text)) throw new RangeError('Invalid review note');
  const { current, legacy } = keys(id, revision);
  if (text) {
    // Encode the text as a single inert field. This preserves code snippets,
    // percent signs and non-ASCII text without placing markup in storage.
    const encoded = encodeURIComponent(text);
    storage.setItem(current, JSON.stringify(encoded));
  } else {
    storage.removeItem(current);
  }
  storage.removeItem(legacy);
}
