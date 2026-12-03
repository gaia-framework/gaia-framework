import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { AssistantAppService } from "../../../../../application/services/assistants/AssistantAppService.js";
import CoreTypes from "../../../../di/types.js";
import { Assistant } from "../../../../../domain/models/assistants/Assistant.js";
import { CreateAssistantRequestSchema } from "../../requests/assistants/CreateAssistantRequestSchema.js";
import { CreateAssistantDto } from "../../../../../application/dtos/assistants/requests/CreateAssistantDto.js";
import { NextFunction, Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { UpdateAssistantRequestSchema } from '../../requests/assistants/UpdateAssistantRequestSchema.js';
import { z } from 'zod';

const AssistantIdSchema = z.string().uuid();

function parseAssistantId(value: unknown): string {
  const parsed = AssistantIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError(400, 'Invalid assistant id');
  }
  return parsed.data;
}

@injectable()
export class AssistantsController {
  constructor(
    @inject(CoreTypes.AssistantAppService) private readonly assistantAppService: AssistantAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {
  }

  async createAssistant(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const createdBy = req.userId;
      if (!createdBy) {
        throw new AppError(401, "Unauthorized: Missing userId");
      }

      const parseResult = CreateAssistantRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        throw new AppError(400, "Invalid create assistant request", { details: parseResult.error });
      }

      const dto: CreateAssistantDto = parseResult.data;

      const assistant: Assistant = await this.assistantAppService.createAssistant(
        dto.name,
        dto.description,
        dto.model,
        dto.instructions,
        createdBy,
        dto.tools ?? [],
        dto.delegation,
        dto.voiceDelegationMode,
      );

      res.status(200).json({ ...assistant });
    } catch (error) {
      this.loggerService.error('Error creating assistant:', error);
      next(error);
    }
  }

  async getAssistant(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const userIdParam = req.userId;

      if (!userIdParam) {
        throw new AppError(401, "Unauthorized: Missing userId");
      }

      const assistantId = parseAssistantId(req.params.assistantId);
      const assistant: Assistant = await this.assistantAppService.getAssistant(assistantId, userIdParam);

      res.status(200).json({ assistant: assistant });
    } catch (error) {
      this.loggerService.error('Error getting assistant:', error);
      next(error);
    }
  }

  async updateAssistant(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.userId) {
        throw new AppError(401, 'Unauthorized: Missing userId');
      }

      const parsed = UpdateAssistantRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'Invalid update assistant request', { details: parsed.error });
      }

      const assistantId = parseAssistantId(req.params.assistantId);
      const assistant = await this.assistantAppService.updateAssistant(
        assistantId,
        req.userId,
        parsed.data,
      );
      res.status(200).json(assistant);
    } catch (error) {
      this.loggerService.error('Error updating assistant:', error);
      next(error);
    }
  }

  async listAssistants(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const userIdParam = req.userId;

      if (!userIdParam) {
        throw new AppError(401, "Unauthorized: Missing userId");
      }

      const assistants: Assistant[] = await this.assistantAppService.listAssistants(userIdParam);
      res.status(200).json({ assistants });
    } catch (error) {
      this.loggerService.error('Error listing assistants:', error);
      next(error);
    }
  }

  async deleteAssistant(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    const userId = req.userId;

    if (!userId) {
      throw new AppError(401, "Unauthorized: Missing userId");
    }

    try {
      const assistantId = parseAssistantId(req.params.assistantId);
      await this.assistantAppService.deleteAssistant(assistantId, userId);
      res.status(200).json({ message: `Assistant with id ${assistantId} deleted` });
    } catch (error) {
      this.loggerService.error('Error deleting assistant:', error);
      next(error);
    }
  }
}
