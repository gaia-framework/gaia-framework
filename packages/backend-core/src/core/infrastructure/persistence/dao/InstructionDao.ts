import type { Instruction } from '../../../domain/models/instructions/Instruction.js';

export interface InstructionDao {
  create(userId: string, content: string): Promise<Instruction>;
  getById(id: string): Promise<Instruction | null>;
  updateByIdAndOwner(id: string, userId: string, content: string): Promise<Instruction | null>;
  deleteByIdAndOwner(id: string, userId: string): Promise<boolean>;
  listByOwner(userId: string): Promise<Instruction[]>;
}
