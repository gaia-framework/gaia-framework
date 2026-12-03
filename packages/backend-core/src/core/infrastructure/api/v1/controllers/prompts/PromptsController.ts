import { inject, injectable } from "inversify";
import { PromptsAppService } from "../../../../../application/services/prompts/PromptsAppService.js";
import CoreTypes from "../../../../di/types.js";
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { Prompt } from "../../../../../domain/models/prompts/Prompt.js";
import {
  CreatePromptRequestSchema,
  UpdatePromptRequestSchema,
} from '../../requests/prompts/PromptRequestSchemas.js';
import { z } from 'zod';

const PromptIdSchema = z.string().uuid();

@injectable()
export class PromptsController {
  constructor(
    @inject(CoreTypes.PromptsAppService) private readonly promptAppService: PromptsAppService
  ) { }

  async createPrompt(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const parsed = CreatePromptRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid create prompt request' });
        return;
      }

      const created: Prompt = await this.promptAppService.createPrompt({
        ...parsed.data,
        userId: req.userId,
      });
      res.json({ prompt: created });
    } catch (error: any) {
      res.status(500).json({ error: `Failed to create prompt: ${error?.message || error}` });
    }
  }

  async getPromptById(req: AuthenticatedRequest, res: Response) {
    try {
      const parsedId = PromptIdSchema.safeParse(req.params.id);
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid prompt id' });
        return;
      }

      const prompt = await this.promptAppService.getPromptById(parsedId.data, userId);

      if (!prompt) {
        res.status(404).json({ error: "Prompt not found" });
        return;
      }
      res.json({ prompt });
    } catch (error: any) {
      res.status(500).json({ error: `Failed to get prompt: ${error?.message || error}` });
    }
  }

  async getUserPrompts(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const prompts: Prompt[] = await this.promptAppService.getUserPrompts(userId);
      res.json({ prompts });
    } catch (error: any) {
      res.status(500).json({ error: `Failed to get user prompts: ${error?.message || error}` });
    }
  }

  async updatePrompt(req: AuthenticatedRequest, res: Response) {
    try {
      const parsedId = PromptIdSchema.safeParse(req.params.id);
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid prompt id' });
        return;
      }

      const parsed = UpdatePromptRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update prompt request' });
        return;
      }

      const updated = await this.promptAppService.updatePrompt(parsedId.data, userId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: "Prompt not found" });
        return;
      }

      res.json({ prompt: updated });
    } catch (error: any) {
      res.status(500).json({ error: `Failed to update prompt: ${error?.message || error}` });
    }
  }

  async deletePrompt(req: AuthenticatedRequest, res: Response) {
    try {
      const parsedId = PromptIdSchema.safeParse(req.params.id);

      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid prompt id' });
        return;
      }

      const deleted = await this.promptAppService.deletePrompt(parsedId.data, userId);
      if (!deleted) {
        res.status(404).json({ error: "Prompt not found" });
        return;
      }
      res.json({ message: "Prompt deleted" });
    } catch (error: any) {
      res.status(500).json({ error: `Failed to delete prompt: ${error?.message || error}` });
    }
  }
}
