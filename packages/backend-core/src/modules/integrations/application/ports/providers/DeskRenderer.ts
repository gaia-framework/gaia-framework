import type { DeskDocument, DeskInput } from '../../../domain/models/Desk.js';

export interface DeskRenderer {
  render(input: DeskInput, report?: boolean): Promise<DeskDocument>;
}
