import type { DeskItem } from '../../models/Desk.js';

export interface DeskOperationOutcome {
  status: string;
  draftReceipt?: string;
}

export type DeskRecoveryState =
  | { current: DeskItem }
  | { outcomes: Map<string, DeskOperationOutcome> };

export interface DeskRepository {
  get(userId: string, id: string): Promise<DeskItem | undefined>;
  contactsById(userId: string, ids: string[]): Promise<Map<string, DeskItem>>;
  list(userId: string): Promise<DeskItem[]>;
  interrupted(userId: string, item: DeskItem, keys: string[]): Promise<DeskRecoveryState>;
  replaceContact(userId: string, original: DeskItem, replacement: DeskItem, pending: DeskItem, receipt: DeskItem): Promise<void>;
  propose(userId: string, item: DeskItem, proposalKey: string): Promise<DeskItem>;
  save(userId: string, item: DeskItem, expected?: DeskItem): Promise<void>;
}
