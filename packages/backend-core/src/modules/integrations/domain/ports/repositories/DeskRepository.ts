import type { DeskItem } from '../../models/Desk.js';

export interface DeskRepository {
  get(userId: string, id: string): Promise<DeskItem | undefined>;
  list(userId: string): Promise<DeskItem[]>;
  interrupted(userId: string, item: DeskItem, keys: string[]): Promise<Map<string, string> | undefined>;
  replaceContact(userId: string, original: DeskItem, replacement: DeskItem, pending: DeskItem, receipt: DeskItem): Promise<void>;
  propose(userId: string, item: DeskItem, proposalKey: string): Promise<DeskItem>;
  save(userId: string, item: DeskItem, expected?: DeskItem): Promise<void>;
}
