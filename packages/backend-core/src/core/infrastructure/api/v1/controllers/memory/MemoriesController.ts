import { MoveProjectResourceSchema } from '../../requests/projects/ProjectRequestSchemas.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import type { ContextScopeResolver } from '../../../../../domain/ports/services/ContextScopeResolver.js';
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { MemoryAppService } from "../../../../../application/services/memory/MemoryAppService.js";
import CoreTypes from "../../../../di/types.js";
import { CreateMemoryRequestSchema } from "../../requests/memories/CreateMemoryRequestSchema.js";
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { MemoryDto } from "../../../../../application/dtos/index.js";
import {
  ListMemoriesRequestSchema,
  UpdateMemoryRequestSchema,
} from "../../requests/memories/UpdateMemoryRequestSchema.js";
import {
  DuplicateMemoryError,
  InvalidMemoryCursorError,
  MemoryNotFoundError,
} from "../../../../../domain/errors/MemoryManagementErrors.js";
import { InvalidMemoryContentError } from "../../../../../domain/services/memory/MemoryPolicy.js";

@injectable()
export class MemoriesController {
  constructor(
    @inject(CoreTypes.MemoryAppService) private readonly memoryAppService: MemoryAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
  ) {
  }

  async createMemory(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const parseResult = CreateMemoryRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const { memory, projectId } = parseResult.data;
      const scope = projectId ? await this.scopes!.forProject(userId, projectId) : undefined;

      await this.memoryAppService.createMemory(userId, memory, scope);

      res.json({ message: 'Memory created' });
    }
    catch (error) {
      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }
      this.loggerService.error('Error creating memory:', {
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
      res.status(500).json({ error: 'An error occurred while creating memory' });
    }
  }

  async getMemories(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }
      
      const hasManagementParameters = req.query.query !== undefined
        || req.query.limit !== undefined
        || req.query.cursor !== undefined
        || req.query.projectId !== undefined;
      if (!hasManagementParameters) {
        const userMemories: MemoryDto[] = await this.memoryAppService.getUserMemories(userId);
        res.json({ memories: userMemories });
        return;
      }

      const parseResult = ListMemoriesRequestSchema.safeParse(req.query);
      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }
      const page = await this.memoryAppService.listMemories(userId, parseResult.data);
      res.json(page);
    }
    catch (error) {
      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }
      if (error instanceof InvalidMemoryCursorError) {
        res.status(400).json({ error: error.message, code: "INVALID_MEMORY_CURSOR" });
        return;
      }
      this.loggerService.error('Error getting memories:', {
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
      res.status(500).json({ error: 'An error occurred while getting memories' });
    }
  }

  async updateMemory(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const memoryId = req.params.memoryId as string;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }
    if (!memoryId) {
      res.status(400).json({ error: "Memory ID is required" });
      return;
    }
    const parseResult = UpdateMemoryRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }
    try {
      const memory = await this.memoryAppService.updateMemory(memoryId, userId, parseResult.data.memory);
      res.json({ memory });
    } catch (error) {
      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }
      if (error instanceof MemoryNotFoundError) {
        res.status(404).json({ error: error.message, code: "MEMORY_NOT_FOUND" });
        return;
      }
      if (error instanceof DuplicateMemoryError) {
        res.status(409).json({ error: error.message, code: "DUPLICATE_MEMORY" });
        return;
      }
      if (error instanceof InvalidMemoryContentError) {
        res.status(400).json({ error: error.message, code: "INVALID_MEMORY_CONTENT" });
        return;
      }
      this.loggerService.error("Error updating memory", {
        memoryId,
        reason: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ error: "An error occurred while updating memory" });
    }
  }

  async deleteMemory(req: AuthenticatedRequest, res: Response) {
    try {
      const memoryId = req.params.memoryId as string;
      const userId = req.userId;

      if (!memoryId) {
        res.status(400).json({ error: 'Memory ID is required' });
        return;
      }

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized: Missing userId' });
        return;
      }

      const deleted = await this.memoryAppService.deleteMemoryForUser(memoryId, userId);
      if (!deleted) {
        res.status(404).json({ error: 'Memory not found or unauthorized' });
        return;
      }

      res.json({ message: 'Memory deleted' });
    }
    catch (error) {
      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }
      this.loggerService.error('Error deleting memory:', {
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
      res.status(500).json({ error: 'An error occurred while deleting memory' });
    }
  }

  async moveMemory(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const body = MoveProjectResourceSchema.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'Choose a project or personal memory.' }); return; }

    try {
      const moved = await this.memoryAppService.moveMemory(req.params.memoryId as string, req.userId, body.data.projectId);
      if (!moved) { res.status(404).json({ error: 'Memory not found.' }); return; }
      res.status(204).end();
    } catch (error) {
      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }
      if (error instanceof DuplicateMemoryError) { res.status(409).json({ error: error.message }); return; }
      this.loggerService.error('Error moving memory', { reason: error instanceof Error ? error.name : 'UnknownError' });
      res.status(500).json({ error: 'Memory could not be moved.' });
    }
  }

  async clearMemories(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }
      const query = ListMemoriesRequestSchema.safeParse(req.query);
      if (!query.success) {
        res.status(400).json({ error: 'Invalid memory scope.' });
        return;
      }
      const deletedCount = await this.memoryAppService.clearMemoriesForUser(userId, undefined, query.data.projectId);
      res.json({ deletedCount });
    } catch (error) {
      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }
      this.loggerService.error("Error clearing memories", {
        reason: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ error: "An error occurred while clearing memories" });
    }
  }
}
