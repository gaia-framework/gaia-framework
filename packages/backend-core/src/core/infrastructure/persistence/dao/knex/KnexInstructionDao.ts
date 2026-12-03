import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import type { Instruction } from '../../../../domain/models/instructions/Instruction.js';
import CoreTypes from '../../../di/types.js';
import type { InstructionDao } from '../InstructionDao.js';

@injectable()
export class KnexInstructionDao implements InstructionDao {
  constructor(
    @inject(CoreTypes.KnexClient)
    private readonly knexClient: Knex,
  ) {}

  async create(userId: string, content: string): Promise<Instruction> {
    const instruction: Instruction = {
      id: uuidv4(),
      userId,
      content,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await this.knexClient('instructions').insert(instruction);
    return instruction;
  }

  async getById(id: string): Promise<Instruction | null> {
    return await this.knexClient<Instruction>('instructions').where({ id }).first() ?? null;
  }

  async updateByIdAndOwner(id: string, userId: string, content: string): Promise<Instruction | null> {
    const updated = await this.knexClient<Instruction>('instructions')
      .where({ id, userId })
      .update({ content, updatedAt: new Date() });
    return updated ? this.getById(id) : null;
  }

  async deleteByIdAndOwner(id: string, userId: string): Promise<boolean> {
    return (await this.knexClient('instructions').where({ id, userId }).del()) > 0;
  }

  async listByOwner(userId: string): Promise<Instruction[]> {
    return this.knexClient<Instruction>('instructions')
      .where({ userId })
      .orderBy('updatedAt', 'desc')
      .orderBy('id', 'asc');
  }
}
