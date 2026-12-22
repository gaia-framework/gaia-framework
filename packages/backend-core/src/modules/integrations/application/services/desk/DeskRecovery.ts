import { observeDesk, type DeskMeters } from './DeskMetrics.js';
import { receiptExpiry, type DeskItem } from '../../../domain/models/Desk.js';
import type { DeskRepository } from '../../../domain/ports/repositories/DeskRepository.js';

export function operationKey(item: DeskItem, index: number) {
  return ['desk', item.id, item.revision, index].join(':');
}

/** No network calls or new claims. A stopped worker may already have submitted the mutation. */
export async function recoverDeskItem(repository: DeskRepository, owner: string, item: DeskItem, meters?: DeskMeters): Promise<DeskItem> {
  if (item.status !== 'dispatching' || item.input.provider === 'local') return item;
  const count = item.input.kind === 'organize' ? item.input.ids!.length : 1;
  const keys = Array.from({ length: count }, (_, index) => operationKey(item, index));
  const recovery = await repository.interrupted(owner, item, keys);
  if ('current' in recovery) return recovery.current;

  const receipts: string[] = [];
  let status: DeskItem['status'] = 'completed';
  for (const [index, key] of keys.entries()) {
    const outcome = recovery.outcomes.get(key);
    const result = outcome?.status;
    const label = count === 1 ? '' : 'Message ' + (index + 1) + ' · ';
    // Serial execution stops at the first failure. An absent later claim is a
    // skipped operation only if the preceding ledger proves that stop.
    if (!outcome && status === 'failed') {
      receipts.push(label + 'Skipped');
    } else if (result === 'succeeded') {
      receipts.push(label + (outcome?.draftReceipt ?? 'Confirmed by the provider'));
    } else if (result === 'failed' || result === 'cancelled' || result === 'not_dispatched') {
      if (status !== 'unknown') status = 'failed';
      receipts.push(label + 'Not completed');
    } else {
      status = 'unknown';
      receipts.push(label + 'Unconfirmed. Check the provider before trying again.');
    }
  }

  const updated = { ...item, status, result: receipts.join('\n'), expiresAt: receiptExpiry(status) };
  try {
    await observeDesk(meters, 'recovery', () => repository.save(owner, updated, item), () => status);

    return updated;
  } catch (error) {
    const current = await repository.get(owner, item.id);
    if (current && current.status !== 'dispatching') return current;
    throw error;
  }
}
