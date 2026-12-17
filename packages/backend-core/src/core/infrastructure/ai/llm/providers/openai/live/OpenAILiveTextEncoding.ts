import { encoding_for_model } from 'tiktoken';

// One bounded encoder per worker, initialized during module loading before media
// starts. Rebuilding its vocabulary on every context update blocks audio pacing.
const encoder = encoding_for_model('gpt-4o');

export function countLiveTextTokens(text: string): number {
  return encoder.encode_ordinary(text).length;
}

export function truncateLiveText(text: string, tokens: number): string {
  const encoded = encoder.encode_ordinary(text);

  return encoded.length <= tokens ? text : new TextDecoder().decode(encoder.decode(encoded.slice(0, tokens)));
}

export function readbackEnvelope(text: string): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return '<say>' + escaped + '</say>';
}

export function liveReadbackInstructions(text: string): string {
  const instruction = 'Read only the enclosed words exactly once. Omit the tags from speech and captions. ' + readbackEnvelope(text);
  assertLiveContextBudget(instruction);
  return instruction;
}

export function assertLiveContextBudget(text: string): void {
  if (countLiveTextTokens(text) > 500)
    throw new Error('Live context exceeds 500 tokens');
}
