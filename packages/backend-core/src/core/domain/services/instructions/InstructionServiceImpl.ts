import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { Instruction } from '../../models/instructions/Instruction.js';
import type { InstructionRepository } from '../../ports/repositories/instructions/InstructionRepository.js';
import type { InstructionService } from './InstructionService.js';

@injectable()
export class InstructionServiceImpl implements InstructionService {
  constructor(
    @inject(CoreTypes.InstructionRepository)
    private readonly repository: InstructionRepository,
  ) {}

  create(userId: string, content: string): Promise<Instruction> {
    return this.repository.create(userId, content);
  }

  getById(id: string): Promise<Instruction | null> {
    return this.repository.getById(id);
  }

  update(id: string, userId: string, content: string): Promise<Instruction | null> {
    return this.repository.updateByIdAndOwner(id, userId, content);
  }

  delete(id: string, userId: string): Promise<boolean> {
    return this.repository.deleteByIdAndOwner(id, userId);
  }

  listByOwner(userId: string): Promise<Instruction[]> {
    return this.repository.listByOwner(userId);
  }
}
