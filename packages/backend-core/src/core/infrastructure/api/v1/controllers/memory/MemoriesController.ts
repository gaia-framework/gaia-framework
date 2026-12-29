import { z } from 'zod';
import { durableKinds } from '../../../../../domain/models/memories/ConsolidatedMemory.js';
import type { CognitiveMemoryStore } from '../../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { ConfigService } from '@gaia-framework/config';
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
    @inject(CoreTypes.CognitiveMemoryStore) private readonly learned?: CognitiveMemoryStore,
    @inject(CoreTypes.ConfigService) private readonly config?: ConfigService,
  ) {
  }

  async chatDefault(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.sendStatus(401);
    if (req.method === 'PUT') {
      const body = z.object({ fresh: z.boolean() }).strict().safeParse(req.body);
      if (!body.success) return res.sendStatus(400);
      await this.learned!.setChatDefault(req.userId, body.data.fresh);
    }
    return res.json({ fresh: await this.learned!.chatDefault(req.userId), ...(req.method === 'GET' && { workUpdatesSupported: true }) });
  }

  async learning(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.sendStatus(401);
    const available = !!(this.config?.getOptionalBoolean('memory.consolidation.enabled') && this.config?.getOptional<string>('memory.consolidation.model')) ||
      !!(this.config?.getOptionalBoolean('adaptiveIdentity.enabled') && this.config?.getOptionalString('adaptiveIdentity.model'));
    if (req.method === 'PUT') {
      const body = z.object({ enabled: z.boolean() }).strict().safeParse(req.body);
      if (!body.success) return res.sendStatus(400);
      if (body.data.enabled && !available) return res.status(409).json({ error: 'Background memory learning is unavailable.' });
      await this.learned!.setLearning(req.userId, body.data.enabled);
    }
    return res.json({ enabled: await this.learned!.learning(req.userId), available });
  }

  async organize(req:AuthenticatedRequest,res:Response) {
    if (!req.userId) return res.sendStatus(401);
    const body = z.object({projectId:z.uuid().nullable()}).strict().safeParse(req.body);
    if (!body.success) return res.sendStatus(400);
    if (!this.config?.getOptionalBoolean('memory.consolidation.enabled') || !await this.learned!.learning(req.userId))
      return res.status(409).json({error:'Background learning must be enabled.'});
    const queued = await this.learned!.prioritize(req.userId,body.data.projectId,Date.now());
    return res.status(202).json({queued});
  }

  async revisions(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.sendStatus(401);
    if (!z.uuid().safeParse(req.params.memoryId).success) return res.sendStatus(400);
    const revisions = await this.learned!.revisions(req.userId,req.params.memoryId as string);
    return revisions.length ? res.json({revisions}) : res.sendStatus(404);
  }

  async listLearned(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.sendStatus(401);
    const params = z.object({kind:z.enum(durableKinds).optional(),query:z.string().max(256).optional(),
      limit:z.coerce.number().int().min(1).max(100).default(50),cursor:z.string().max(90).optional()}).strict().safeParse(req.query);
    if (!params.success) return res.sendStatus(400);
    const {kind,query,limit,cursor}=params.data;
    let after:{time:number;id:string}|undefined;
    if(cursor!==undefined) {
      const [time,id,extra]=cursor.split('.');
      if(extra!==undefined || !/^\d{1,15}$/u.test(time) || !z.uuid().safeParse(id).success) return res.sendStatus(400);
      after={time:Number(time),id};
    }
    const rows=await this.learned!.list(req.userId,undefined,kind,query,true,undefined,undefined,undefined,{limit:limit+1,after});
    const memories=rows.slice(0,limit), last=memories.at(-1);
    return res.json({memories,...(last && rows.length>limit && {nextCursor:last.recordedAt+'.'+last.id})});
  }

  async manageLearned(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.sendStatus(401);
    const changes = z.object({ content:z.string().trim().min(1).max(1200).optional(), pinned:z.boolean().optional(),
      state:z.enum(['open','completed','cancelled']).optional() }).strict().refine(body => Object.keys(body).length > 0).safeParse(req.body);
    if (!changes.success || !z.uuid().safeParse(req.params.memoryId).success) return res.sendStatus(400);
    try {
      const id = await this.learned!.manage(req.userId,req.params.memoryId as string,changes.data);
      return id ? res.json({id}) : res.sendStatus(404);
    } catch (e) {
      if (e instanceof TypeError) return res.sendStatus(400);
      throw e;
    }
  }

  async forgetLearned(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.sendStatus(401);
    if (!z.uuid().safeParse(req.params.memoryId).success) return res.sendStatus(400);
    return res.sendStatus(await this.learned!.forget(req.userId, req.params.memoryId as string) ? 204 : 404);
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
