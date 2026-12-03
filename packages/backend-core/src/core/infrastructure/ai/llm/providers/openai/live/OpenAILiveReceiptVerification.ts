// Keep digits, signs, units and modifiers significant. Unfamiliar renderings fail closed.
const counts = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');

function receiptWords(text: string): string {
  return text.normalize('NFC')
    .replaceAll('’', "'")
    .replace(/[,.!?;:](?!\d)/gu, ' ')
    .replace(/(?<![\p{L}\p{N}])\p{L}+(?![\p{L}\p{N}])/gu, word => {
      const value = counts.indexOf(word.toLowerCase());
      if (value >= 0) return String(value);
      // For arbitrary tool text we cannot distinguish a capitalized word from a unit or identifier.
      return word;
    })
    .trim().replace(/\s+/gu, ' ');
}

/** Verify the complete uncued transcription. Similarity or a matching number alone is insufficient. */
export function matchesReceiptSpeech(expected: string, heard: string): boolean {
  const words = receiptWords(expected);
  return Boolean(words) && words === receiptWords(heard);
}
