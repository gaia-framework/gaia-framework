import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { successorUnavailable, type NativeSuccessorRecipient, type SuccessorCompletion, type SuccessorHandoffIntent,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorStartupClaim,
  type SuccessorStartupTicket } from './MachineSuccessorIntent.js';
import { parseSuccessorClaim, parseSuccessorCompletion, parseSuccessorHandoff, parseSuccessorTicket } from './MachineSuccessorRecords.js';

export interface SuccessorHistoryEntry {
  intent: SuccessorHandoffIntent; intentSha256: string;
  ticket?: SuccessorStartupTicket; ticketSha256?: string;
  claim?: SuccessorStartupClaim; claimSha256?: string;
  completion?: SuccessorCompletion; completionSha256?: string;
}

/** One immutable linear history. Missing, forked, orphaned and extra phase records refuse. */
export function readSuccessorHistory(files: ReadonlyMap<string, string>, preparation: SuccessorPreparationIntent,
  prepared: SuccessorPreparationReceipt): SuccessorHistoryEntry[] {
  if (files.size > 4096) successorUnavailable();
  const groups = groupHistory(files), entries = [...groups].map(([operationId, group]) => readEntry(operationId, group, preparation, prepared));
  const ordered: SuccessorHistoryEntry[] = [];
  let previous: string | null = null;
  while (ordered.length < entries.length) {
    const candidates = entries.filter(entry => entry.intent.request.previousCompletionSha256 === previous);
    if (candidates.length !== 1) successorUnavailable();
    const next = candidates[0];
    if (ordered.includes(next)) successorUnavailable();
    ordered.push(next);
    if (!next.completionSha256) break;
    previous = next.completionSha256;
  }
  if (ordered.length !== entries.length) successorUnavailable();

  return ordered;
}

export function assertRecipientBinding(recipient: NativeSuccessorRecipient, intent: SuccessorHandoffIntent): void {
  const { prepared, preparation } = intent;
  if (recipient.installationId !== prepared.successorId || JSON.stringify(recipient.input) !== JSON.stringify(prepared.successorInput)
    || recipient.configurationSha256 !== preparation.snapshot.configurationSha256 || recipient.serviceSha256 !== prepared.serviceSha256
    || recipient.selectionSha256 !== prepared.selectionSha256 || recipient.bootstrapAuthoritySha256 !== prepared.bootstrapAuthoritySha256) successorUnavailable();
}

function groupHistory(files: ReadonlyMap<string, string>): Map<string, Map<string, string>> {
  const groups = new Map<string, Map<string, string>>();
  for (const [name, bytes] of files) {
    const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.(intent|start|claim|completed)\.json$/.exec(name);
    if (!match) successorUnavailable();
    let group = groups.get(match[1]);
    if (!group) {
      group = new Map();
      groups.set(match[1], group);
    }
    if (group.has(match[2])) successorUnavailable();
    group.set(match[2], bytes);
  }
  return groups;
}

function readEntry(operationId: string, files: ReadonlyMap<string, string>, preparation: SuccessorPreparationIntent,
  prepared: SuccessorPreparationReceipt): SuccessorHistoryEntry {
  const bytes = files.get('intent');
  if (!bytes) successorUnavailable();
  const intent = parseSuccessorHandoff(bytes), entry: SuccessorHistoryEntry = { intent, intentSha256: digest(bytes) };
  if (intent.operationId !== operationId) successorUnavailable();
  if (JSON.stringify(intent.preparation) !== JSON.stringify(preparation) || JSON.stringify(intent.prepared) !== JSON.stringify(prepared)) successorUnavailable();
  const ticket = files.get('start'), claim = files.get('claim'), completed = files.get('completed');
  assertPhaseOrder(files);
  if (ticket) {
    entry.ticket = parseSuccessorTicket(ticket);
    entry.ticketSha256 = digest(ticket);
    assertTicket(entry);
  }
  if (claim) {
    entry.claim = parseSuccessorClaim(claim);
    entry.claimSha256 = digest(claim);
    assertClaim(entry);
  }
  if (completed) {
    entry.completion = parseSuccessorCompletion(completed);
    entry.completionSha256 = digest(completed);
    assertCompletion(entry);
  }

  return entry;
}

function assertPhaseOrder(files: ReadonlyMap<string, string>): void {
  if (files.has('claim') && !files.has('start')) successorUnavailable();
  if (files.has('completed') && !files.has('claim')) successorUnavailable();
}

function assertTicket(entry: SuccessorHistoryEntry): void {
  const ticket = entry.ticket!;
  if (ticket.operationId !== entry.intent.operationId || ticket.intentSha256 !== entry.intentSha256
    || JSON.stringify(ticket.issuer) !== JSON.stringify(entry.intent.issuer)) successorUnavailable();
}

function assertClaim(entry: SuccessorHistoryEntry): void {
  const claim = entry.claim!;
  if (claim.operationId !== entry.intent.operationId || claim.ticketSha256 !== entry.ticketSha256) successorUnavailable();
  assertRecipientBinding(claim.recipient, entry.intent);
}

function assertCompletion(entry: SuccessorHistoryEntry): void {
  const completed = entry.completion!;
  if (completed.operationId !== entry.intent.operationId || completed.intentSha256 !== entry.intentSha256
    || completed.claimSha256 !== entry.claimSha256 || completed.previousCompletionSha256 !== entry.intent.request.previousCompletionSha256
    || JSON.stringify(completed.recipient) !== JSON.stringify(entry.claim!.recipient)) successorUnavailable();
}
