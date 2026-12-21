import type { DeskDocument, DeskEntry, DeskInput, DeskSearch } from '../../../domain/models/Desk.js';

export interface DeskContext {
  input: DeskInput;
  sender: string;
  token: string;
  document?: DeskDocument;
}

export interface DeskGateway {
  search(token: string, query: DeskSearch): Promise<{ entries: DeskEntry[]; partial: boolean }>;
  messageLink?(token: string, google: boolean, sender: string, messageId: string): Promise<string>;
  checkDraft?(token: string, input: DeskInput, receipt: string): Promise<'changed' | 'unchanged' | 'unavailable'>;
  contact(token: string, google: boolean, id: string): Promise<DeskEntry>;
  inspect(context: DeskContext): Promise<string[]>;
  apply(context: DeskContext, operationKey: string, authorize: () => Promise<void>, approved: string[]): Promise<string>;
}
