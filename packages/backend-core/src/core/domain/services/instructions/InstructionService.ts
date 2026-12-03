import type { Instruction } from '../../models/instructions/Instruction.js';

export interface InstructionService {
  create(userId: string, content: string): Promise<Instruction>;
  getById(id: string): Promise<Instruction | null>;
  update(id: string, userId: string, content: string): Promise<Instruction | null>;
  delete(id: string, userId: string): Promise<boolean>;
  listByOwner(userId: string): Promise<Instruction[]>;
}
