import { Buffer } from 'node:buffer';
import { OwnerBootstrapError } from '../errors/OwnerAuthorityErrors.js';

const MINIMUM_CHARACTERS = 12;
const MAXIMUM_UTF8_BYTES = 72;

function containsControlCharacter(value: string): boolean {
  return Array.from(value).some(character => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined
      && (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f));
  });
}

export function validateOwnerPassword(password: string): string {
  const characterCount = Array.from(password).length;
  const byteCount = Buffer.byteLength(password, 'utf8');
  if (
    characterCount < MINIMUM_CHARACTERS
    || byteCount > MAXIMUM_UTF8_BYTES
    || containsControlCharacter(password)
  ) {
    throw new OwnerBootstrapError(
      'Owner passwords must contain 12 or more characters, use at most 72 UTF-8 bytes, and contain no control characters.',
    );
  }
  return password;
}
