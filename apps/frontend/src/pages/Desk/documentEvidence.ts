import type { DeskItem } from '@gaia-framework/core-sdk';

const suffix = / · ([1-9][0-9]{0,6}) bytes · SHA-256 ([a-f0-9]{64})$/;

export function documentEvidence(item: DeskItem) {
  if (!item.input.attachmentId && item.input.kind !== 'document') return;
  const index = Number(item.input.provider === 'local') + Number(!!item.input.recipientSources?.length);
  const line = item.details[index];
  if (!line) return;
  const parts = suffix.exec(line);
  if (!parts || !parts.index || Number(parts[1]) > 1_000_000) return;

  return { line, name: line.slice(0, parts.index), bytes: Number(parts[1]), hash: parts[2] };
}

export function matchesAttachment(review: DeskItem, original: DeskItem) {
  const evidence = documentEvidence(review);

  return !!evidence && original.id === review.input.attachmentId && original.status === 'completed'
    && original.input.provider === 'local' && original.input.kind === 'document'
    && evidence.line === documentEvidence(original)?.line;
}

export async function verifiedDownload(item: DeskItem, response: Response) {
  const evidence = documentEvidence(item);
  if (!response.ok || !evidence) throw new Error('Missing document evidence.');
  const data = await response.arrayBuffer();
  if (data.byteLength !== evidence.bytes) throw new Error('Incomplete document.');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const hex = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== evidence.hash) throw new Error('Document changed.');

  return new Blob([data], { type: 'application/octet-stream' });
}
