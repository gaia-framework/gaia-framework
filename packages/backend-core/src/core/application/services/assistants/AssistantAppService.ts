import { Assistant } from "../../../domain/models/assistants/Assistant.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import type { UpdateAssistantDto } from '../../dtos/assistants/requests/UpdateAssistantDto.js';

export interface AssistantAppService {
  createAssistant(
    name: string,
    description: string,
    model: string,
    instructions: string,
    createdBy: string,
    tools?: ToolReference[] | null,
    delegation?: { enabled: boolean },
    voiceDelegationMode?: Assistant['voiceDelegationMode'],
  ): Promise<Assistant>;
  listAssistants(userId: string): Promise<Assistant[]>;
  updateAssistant(assistantId: string, userId: string, updates: UpdateAssistantDto): Promise<Assistant>;
  deleteAssistant(assistantId: string, userId: string): Promise<void>;
  getAssistant(assistantId: string, userId: string): Promise<Assistant>;
}
