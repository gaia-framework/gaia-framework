import { hash } from 'node:crypto';

/**
 * GitHub's Git Trees API identifies a blob by the Git wire format (header plus raw bytes).
 * This ID is for Git interoperability only. Report and artifact integrity use SHA-256/512.
 */
export function gitBlobId(content: string | Buffer): string {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const header = Buffer.from('blob ' + bytes.length + '\0', 'ascii');
  return hash('sha1', Buffer.concat([header, bytes]), 'hex');
}
