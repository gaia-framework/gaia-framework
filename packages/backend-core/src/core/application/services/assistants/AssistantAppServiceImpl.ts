import { injectable, inject } from "inversify";
import { AssistantAppService } from "./AssistantAppService.js";
import { Assistant } from "../../../domain/models/assistants/Assistant.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import AssistantRepository from "../../../domain/ports/repositories/assistants/AssistantRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { AssistantService } from "../../../domain/services/index.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { UpdateAssistantDto } from '../../dtos/assistants/requests/UpdateAssistantDto.js';

@injectable()
export class AssistantAppServiceImpl implements AssistantAppService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.AssistantService) private readonly assistantService: AssistantService,
    @inject(CoreTypes.AssistantRepository) private readonly assistantRepository: AssistantRepository,
  ) {
  }

  async listAssistants(userId: string): Promise<Assistant[]> {
    return await this.assistantService.listAssistants(userId);
  }

  async createAssistant(
    name: string,
    description: string,
    model: string,
    instructions: string,
    createdBy: string,
    tools?: ToolReference[] | null,
    delegation?: { enabled: boolean },
    voiceDelegationMode?: Assistant['voiceDelegationMode'],
  ): Promise<Assistant> {
    try {
      this.loggerService.info(
        `Creating Assistant: name=${name}, model=${model}, createdBy=${createdBy}`
      );

      const assistant: Assistant = await this.assistantService.createAssistant(
        name,
        description,
        model,
        instructions,
        createdBy,
        tools ?? undefined,
      );

      assistant.delegation = delegation;
      assistant.voiceDelegationMode = voiceDelegationMode;

      this.loggerService.info(`Saving assistant with id ${assistant.id}`);
      const result: Assistant = await this.assistantRepository.saveAssistant(assistant, instructions);

      return result;
    } catch (error) {
      this.loggerService.error('Error creating assistant:', error);
      throw error;
    }
  }

  async deleteAssistant(assistantId: string, userId: string): Promise<void> {
    const deleted = await this.assistantService.deleteAssistant(assistantId, userId);
    if (!deleted) {
      throw new AppError(404, 'Assistant not found');
    }
  }

  async updateAssistant(
    assistantId: string,
    userId: string,
    updates: UpdateAssistantDto,
  ): Promise<Assistant> {
    const current = await this.assistantService.getAssistantForUser(assistantId, userId);
    if (!current) {
      throw new AppError(404, 'Assistant not found');
    }

    const instructions = updates.instructions?.trim() ?? current.instructions;
    return this.assistantRepository.saveAssistant({
      ...current,
      ...updates,
      voiceDelegationMode: updates.voiceDelegationMode === undefined ? current.voiceDelegationMode : updates.voiceDelegationMode ?? undefined,
      instructions,
      tools: updates.tools === undefined ? current.tools : updates.tools,
      createdBy: current.createdBy,
      createdAt: current.createdAt,
      id: current.id,
    }, instructions);
  }

  async getAssistant(assistantId: string, userId: string): Promise<Assistant> {
    const assistant = await this.assistantService.getAssistantForUser(assistantId, userId);
    if (!assistant) {
      throw new AppError(404, 'Assistant not found');
    }
    return assistant;
  }

}
