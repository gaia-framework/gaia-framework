import { Prompt } from '../../../../domain/models/prompts/Prompt.js';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { PromptsDao } from '../PromptsDao.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class KnexPromptsDao implements PromptsDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async create(
    prompt: Omit<Prompt, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<Prompt> {
    const [row] = await this.knexClient('prompts')
      .insert({
        id: randomUUID(),
        ...prompt,
        content: JSON.stringify(prompt.content),
      })
      .returning('*');
    return deserializePrompt(row);
  }

  async getByIdForUser(id: string, userId: string): Promise<Prompt | undefined> {
    const row = await this.knexClient<Prompt>('prompts')
      .where({ id, userId })
      .first();
    return row ? deserializePrompt(row) : undefined;
  }

  async getByUser(userId: string, limit = 20, offset = 0): Promise<Prompt[]> {
    const rows = await this.knexClient<Prompt>('prompts')
      .where({ userId })
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .offset(offset);
    return rows.map(deserializePrompt);
  }

  async updateForUser(
    id: string,
    userId: string,
    updates: Partial<Pick<Prompt, 'name' | 'description' | 'content'>>,
  ): Promise<Prompt | null> {
    const persistenceUpdates = {
      ...updates,
      ...(updates.content === undefined ? {} : { content: JSON.stringify(updates.content) }),
      updatedAt: new Date().toISOString(),
    };
    const [row] = await this.knexClient('prompts')
      .where({ id, userId })
      .update(persistenceUpdates)
      .returning('*');
    return row ? deserializePrompt(row) : null;
  }

  async deleteForUser(id: string, userId: string): Promise<boolean> {
    const rows = await this.knexClient<Prompt>('prompts')
      .where({ id, userId })
      .del();
    return rows > 0;
  }

}

function deserializePrompt(row: Prompt): Prompt {
  return {
    ...row,
    content: typeof row.content === 'string'
      ? JSON.parse(row.content)
      : row.content,
  };
}
