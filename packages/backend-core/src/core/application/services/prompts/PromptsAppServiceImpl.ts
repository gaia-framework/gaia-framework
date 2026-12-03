import { inject, injectable } from "inversify";
import { Prompt, PromptContentPiece } from "../../../domain/models/prompts/Prompt.js";
import { PromptsRepository } from "../../../domain/ports/repositories/prompts/PromptsRepository.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { PromptsAppService } from "./PromptsAppService.js";

@injectable()
export class PromptsAppServiceImpl implements PromptsAppService {
  constructor(
    @inject(CoreTypes.PromptsRepository) private readonly promptRepository: PromptsRepository
  ) { }

  async createPrompt(prompt: Omit<Prompt, 'id' | 'createdAt' | 'updatedAt'>): Promise<Prompt> {
    return this.promptRepository.create(prompt);
  }

  async getPromptById(id: string, userId: string): Promise<Prompt | undefined> {
    return this.promptRepository.getByIdForUser(id, userId);
  }

  async getUserPrompts(userId: string, limit?: number, offset?: number): Promise<Prompt[]> {
    return this.promptRepository.getByUser(userId, limit, offset);
  }

  async updatePrompt(
    id: string,
    userId: string,
    updates: Partial<Pick<Prompt, 'name' | 'description' | 'content'>>,
  ): Promise<Prompt | null> {
    return this.promptRepository.updateForUser(id, userId, updates);
  }

  async deletePrompt(id: string, userId: string): Promise<boolean> {
    return this.promptRepository.deleteForUser(id, userId);
  }

  async generatePromptText(
    promptId: string,
    userId: string,
    variables?: { [key: string]: string; },
  ): Promise<string> {
    const prompt = await this.getPromptById(promptId, userId);
    if (!prompt) {
      throw new Error(`Prompt with id ${promptId} not found`);
    }

    const requiredVars = prompt.content
      .filter((piece): piece is { type: "input_variable"; name: string } => piece.type === 'input_variable')
      .map(piece => piece.name);

    // Validate all required variables are provided
    if (requiredVars.length > 0) {
      const missing = requiredVars.filter(v => !variables || !(v in variables));
      if (missing.length > 0) {
        throw new Error(`Missing required variables for prompt ${promptId}: ${missing.join(', ')}`);
      }
    }

    let content: PromptContentPiece[] = prompt.content;
    if (variables) {
      content = content.map(piece => {
        if (piece.type === 'text' && piece.text) {
          let text = piece.text;
          for (const [key, value] of Object.entries(variables)) {
            text = text.replace(new RegExp(`{{${key}}}`, 'g'), value);
          }
          return { ...piece, text };
        }
        return piece;
      });
    }

    // Join all text and variable pieces into a single string
    const result = content.map(piece => {
      if (piece.type === 'text' && piece.text) return piece.text;
      if (piece.type === 'input_variable' && piece.name) return variables?.[piece.name] ?? `{{${piece.name}}}`;
      return '';
    }).join('');

    return result;
  }
}
