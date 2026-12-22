// Only the receipt format emitted by Desk mail can carry a mailbox ID into a
// recovered review or a subsequent draft check. Never surface arbitrary ledger text.
export function parseDraftReceipt(value: unknown) {
  if (typeof value !== 'string') return;
  const match = /^Draft saved to mailbox · ID: ([\w=+@.~!-]+) · (?:Revision: ([0-9a-f]{64})|No revision available)$/.exec(value);
  if (!match || match[1] === '.' || match[1] === '..') return;

  return { receipt: value, id: match[1], revision: match[2] };
}
