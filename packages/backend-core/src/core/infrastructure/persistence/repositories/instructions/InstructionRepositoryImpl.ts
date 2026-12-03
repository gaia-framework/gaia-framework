import { inject, injectable } from 'inversify';
import type { Instruction } from '../../../../domain/models/instructions/Instruction.js';
import type { InstructionRepository } from '../../../../domain/ports/repositories/instructions/InstructionRepository.js';
import CoreTypes from '../../../di/types.js';
import type { InstructionDao } from '../../dao/InstructionDao.js';

@injectable()
export class InstructionRepositoryImpl implements InstructionRepository {
  constructor(
    @inject(CoreTypes.InstructionDao)
    private readonly dao: InstructionDao,
  ) {}

  create(userId: string, content: string): Promise<Instruction> {
    return this.dao.create(userId, content);
  }

  getById(id: string): Promise<Instruction | null> {
    return this.dao.getById(id);
  }

  updateByIdAndOwner(id: string, userId: string, content: string): Promise<Instruction | null> {
    return this.dao.updateByIdAndOwner(id, userId, content);
  }

  deleteByIdAndOwner(id: string, userId: string): Promise<boolean> {
    return this.dao.deleteByIdAndOwner(id, userId);
  }

  listByOwner(userId: string): Promise<Instruction[]> {
    return this.dao.listByOwner(userId);
  }
}
