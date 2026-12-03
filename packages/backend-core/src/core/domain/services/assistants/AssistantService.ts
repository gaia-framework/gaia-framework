import { Assistant } from "../../models/assistants/Assistant.js";
import { ToolReference } from "../../models/tools/ToolReference.js";

export interface AssistantService {
  createAssistant(
    name: string,
    description: string,
    model: string,
    instructions: string,
    createdBy: string,
    tools?: ToolReference[],
    instructionsId?: string,
  ): Promise<Assistant>;
  getAssistantForUser(assistantId: string, userId: string): Promise<Assistant | null>;
  deleteAssistant(assistantId: string, userId: string): Promise<boolean>;
  listAssistants(userId: string): Promise<Assistant[]>;
}
