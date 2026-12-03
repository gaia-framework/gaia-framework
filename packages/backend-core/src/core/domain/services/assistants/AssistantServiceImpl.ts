import { inject, injectable } from "inversify";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { v4 as uuidv4 } from 'uuid';
import { Assistant } from "../../models/assistants/Assistant.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import AssistantRepository from "../../ports/repositories/assistants/AssistantRepository.js";
import { AssistantService } from "./AssistantService.js";
import { ToolReference } from "../../models/tools/ToolReference.js";

@injectable()
export class AssistantServiceImpl implements AssistantService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.AssistantRepository) private readonly assistantRepository: AssistantRepository,
  ) {
  }

  async createAssistant(
    name: string,
    description: string,
    model: string,
    instructions: string,
    createdBy: string,
    tools?: ToolReference[],
    instructionsId?: string
  ): Promise<Assistant> {
    const normalizedInstructions = instructions.trim();
    if (!normalizedInstructions) {
      throw new Error('Assistant instructions are required');
    }

    const assistant: Assistant = {
      id: uuidv4(),
      name,
      description,
      model,
      instructions: normalizedInstructions,
      createdAt: new Date().toISOString(),
      createdBy,
      instructionsId,
      tools: tools
    };

    this.loggerService.info('Created GAIA assistant', {
      assistantId: assistant.id,
      model: assistant.model,
      hasInstructions: true,
      toolCount: tools?.length ?? 0,
    });
    return assistant;
  }

  async getAssistantForUser(assistantId: string, userId: string): Promise<Assistant | null> {
    return await this.assistantRepository.getAssistantForUser(assistantId, userId);
  }

  async deleteAssistant(assistantId: string, userId: string): Promise<boolean> {
    return await this.assistantRepository.deleteAssistant(assistantId, userId);
  }

  async listAssistants(userId: string): Promise<Assistant[]> {
    return await this.assistantRepository.listAssistantsForUser(userId);
  }
}
