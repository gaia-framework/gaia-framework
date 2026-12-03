import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { AssistantDao } from "../AssistantDao.js";
import { Assistant } from "../../../../domain/models/assistants/Assistant.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { v4 as uuidv4 } from 'uuid';
import type { ToolReference } from '../../../../domain/models/tools/ToolReference.js';

/** SQLite returns JSON text; PostgreSQL returns decoded json/jsonb values. */
export function decodeAssistantTools(value: unknown): ToolReference[] | null {
  const decoded: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  // Omitted policy is not an explicit empty allowlist.
  if (decoded == null) return null;
  if (!Array.isArray(decoded) || decoded.some(tool => !tool || typeof tool !== 'object'
    || typeof tool.name !== 'string' || !tool.name.trim())) {
    throw new Error('Invalid stored Assistant tool configuration');
  }
  return decoded.map(tool => ({ name: tool.name }));
}

@injectable()
export class KnexAssistantDao implements AssistantDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  private buildAssistantQuery() {
    return this.knexClient('assistants')
      .leftJoin('instructions as instruction_records', 'assistants.instructionsId', 'instruction_records.id')
      .select('assistants.*', 'instruction_records.content as resolvedInstructions');
  }

  async saveAssistant(assistant: Assistant, instructions?: string): Promise<Assistant> {
    const tools = decodeAssistantTools(assistant.tools);
    const normalizedInstructions = (instructions ?? assistant.instructions).trim();
    if (!normalizedInstructions) {
      throw new Error('Assistant instructions are required');
    }
    const instructionsId = await this.knexClient.transaction(async (transaction) => {
      const current = await transaction<Assistant>('assistants').where({ id: assistant.id }).forUpdate().first();
      if (current?.createdBy && current.createdBy !== assistant.createdBy) {
        throw new Error('Assistant ownership cannot be transferred');
      }

      const instructionOwner = assistant.createdBy;
      const resolvedInstructionsId = await this.saveInstruction(
        transaction,
        current?.instructionsId ?? assistant.instructionsId ?? null,
        instructionOwner,
        normalizedInstructions,
      );
      await transaction('assistants').insert({
        id: assistant.id,
        name: assistant.name,
        description: assistant.description,
        model: assistant.model,
        createdAt: assistant.createdAt,
        externalId: assistant.externalId,
        createdBy: instructionOwner,
        instructionsId: resolvedInstructionsId,
        voiceDelegationMode: assistant.voiceDelegationMode ?? null,
        delegation: assistant.delegation ? JSON.stringify(assistant.delegation) : null,
        tools: tools === null ? null : JSON.stringify(tools),
      }).onConflict('id').merge();
      return resolvedInstructionsId;
    });

    this.loggerService.info(`Assistant ${assistant.id} saved`);
    return {
      ...assistant,
      tools,
      instructions: normalizedInstructions,
      instructionsId,
    };
  }

  private async saveInstruction(
    transaction: Knex.Transaction,
    currentId: string | null,
    userId: string | null | undefined,
    content: string,
  ): Promise<string> {
    if (!userId) throw new Error('Assistant instruction ownership requires a creator');

    const now = new Date();
    if (currentId) {
      const updated = await transaction('instructions')
        .where({ id: currentId, userId })
        .update({ content, updatedAt: now });
      if (updated) return currentId;
    }

    const id = uuidv4();
    await transaction('instructions').insert({ id, userId, content, createdAt: now, updatedAt: now });
    return id;
  }

  async getAssistantForUser(id: string, userId: string): Promise<Assistant | null> {
    const record = await this.buildAssistantQuery()
      .where({ 'assistants.id': id, 'assistants.createdBy': userId })
      .first();

    if (!record) return null;

    return {
      ...record,
      instructions: record.resolvedInstructions ?? record.instructions,
      voiceDelegationMode: record.voiceDelegationMode ?? undefined,
      delegation: typeof record.delegation === 'string' ? JSON.parse(record.delegation) : record.delegation ?? undefined,
      tools: decodeAssistantTools(record.tools),
    };
  }

  async deleteAssistant(id: string, userId: string): Promise<boolean> {
    const deleted = await this.knexClient.transaction(async (transaction) => {
      const assistant = await transaction<Assistant>('assistants')
        .where({ id, createdBy: userId })
        .forUpdate()
        .first();
      if (!assistant) return false;
      const deletedCount = await transaction('assistants').where({ id, createdBy: userId }).del();
      if (!deletedCount) return false;
      if (assistant.instructionsId && assistant.createdBy) {
        await transaction('instructions').where({
          id: assistant.instructionsId,
          userId: assistant.createdBy,
        }).del();
      }
      return true;
    });
    if (deleted) this.loggerService.info(`Assistant ${id} deleted`);
    return deleted;
  }

  async listAssistantsForUser(userId: string): Promise<Assistant[]> {
    const records = await this.buildAssistantQuery()
      .where('assistants.createdBy', userId)
      .orderBy('assistants.createdAt', 'desc');

    return records.map((a) => ({
      ...a,
      instructions: a.resolvedInstructions ?? a.instructions,
      voiceDelegationMode: a.voiceDelegationMode ?? undefined,
      delegation: typeof a.delegation === 'string' ? JSON.parse(a.delegation) : a.delegation ?? undefined,
      tools: decodeAssistantTools(a.tools),
    }));
  }
}
