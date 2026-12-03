import type { ChatMessage } from '../../types';

/** Move just this row across known sequence boundaries. Local rows can still be awaiting persistence. */
export function placeSavedVoiceMessage(rows: ChatMessage[], current: number): boolean {
  const sequence = rows[current].sequence;

  if (typeof sequence !== 'number')
    return false;

  const before = rows.findIndex((row, index) => index < current && typeof row.sequence === 'number' && row.sequence > sequence);
  const target = before >= 0 ? before : rows.findLastIndex((row, index) =>
    index > current && typeof row.sequence === 'number' && row.sequence < sequence);

  if (target < 0)
    return false;

  const [row] = rows.splice(current, 1);
  rows.splice(target, 0, row);
  return true;
}
