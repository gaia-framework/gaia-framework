import { ConversationPinRequest } from '../../requests/conversations/ConversationNavigation.js';
import { chatPreferences } from '../../../../../domain/params/conversations/ChatPreferences.js';
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ConversationAppService } from "../../../../../application/services/conversations/ConversationAppService.js";
import CoreTypes from "../../../../di/types.js";
import { CreateConversationRequestSchema } from "../../requests/conversations/CreateConversationRequestSchema.js";
import { MarkConversationReadRequestSchema } from "../../requests/conversations/MarkConversationReadRequestSchema.js";
import { UpdateConversationRequestSchema } from "../../requests/conversations/UpdateConversationRequestSchema.js";
import { CreateConversationDto } from "../../../../../application/dtos/conversations/requests/CreateConversationDto.js";
import { NextFunction, Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import type { UserEventStore } from '../../../../../domain/ports/repositories/users/UserEventStore.js';
import type { MetricsService } from '../../../../../domain/ports/metrics/MetricsService.js';
import { hashTelemetryIdentifier, resolveRequestClientClass } from '../../../../services/telemetry/TelemetryContextUtils.js';
import type { ConversationRecallPreferenceAppService } from '../../../../../application/services/conversation-recall/ConversationRecallPreferenceAppService.js';
import { UpdateConversationRecallPreferenceRequestSchema } from '../../requests/conversations/UpdateConversationRecallPreferenceRequestSchema.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

const CLIENT_MUTATION_ID_HEADER = 'Client-Mutation-Id';

@injectable()
export class ConversationController {
  constructor(
    @inject(CoreTypes.ConversationAppService) private readonly conversationAppService: ConversationAppService,
    @inject(CoreTypes.UserEventStore) private readonly userEventStore: UserEventStore,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConversationRecallPreferenceAppService)
    private readonly conversationRecallPreferences: ConversationRecallPreferenceAppService,
  ) {
  }

  async getConversationRecallPreference(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }
    try {
      res.status(200).json(await this.conversationRecallPreferences.get(req.userId));
    } catch (error) {
      this.loggerService.error("Error getting conversation recall preference", {
        userId: req.userId,
        reason: error instanceof Error ? error.message : String(error),
      });
      res.status(500).json({ error: "Conversation recall preference is temporarily unavailable" });
    }
  }

  async updateConversationRecallPreference(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }
    const parsed = UpdateConversationRecallPreferenceRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      res.status(200).json(await this.conversationRecallPreferences.update(req.userId, parsed.data.enabled));
    } catch (error) {
      this.loggerService.error("Error updating conversation recall preference", {
        userId: req.userId,
        reason: error instanceof Error ? error.message : String(error),
      });
      res.status(500).json({ error: "Conversation recall preference could not be updated" });
    }
  }

  async createConversation(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
    const startedAt = Date.now();
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const parseResult = CreateConversationRequestSchema.safeParse({
        ...req.body,
        userId: req.userId,
      });

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const dto: CreateConversationDto = parseResult.data;
      const clientMutationIdHeader = req.get(CLIENT_MUTATION_ID_HEADER);
      const clientMutationId = clientMutationIdHeader && /^[0-9a-fA-F-]{36}$/.test(clientMutationIdHeader)
        ? clientMutationIdHeader
        : undefined;

      this.loggerService.info(
        `Creating conversation: model=${dto.model}, assistantId=${dto.assistantId}`
      );

      const convo = await this.conversationAppService.createConversation(dto, clientMutationId, {
        sourceServiceUserId: req.actorServiceUserId,
        sourceExternalProvider: req.actorExternalProvider,
      });

      this.loggerService.info('[ConversationController] POST /conversations completed', {
        userId: req.userId,
        conversationId: convo.id,
        assistantId: dto.assistantId ?? null,
        model: dto.model ?? null,
        durationMs: Date.now() - startedAt,
      });

      res.json(convo);
    } catch (error) {
      this.loggerService.error('Error processing conversation requests:', error);
      if (next) {
        next(error);
        return;
      }
      res.status(500).json({ error: 'An error occurred while processing the conversation request' });
    }
  }

  async deleteConversation(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const id = req.params.conversationId as string;

      await this.conversationAppService.deleteConversation(id, req.userId);

      res.json({ message: "Conversation deleted successfully" });
    } catch (error) {
      this.loggerService.error('Error deleting conversation:', error);
      if (error instanceof AppError) { res.status(error.statusCode).json(error.toJSON()); return; }
      res.status(500).json({ error: `An error occurred while deleting the conversation: ${error}` });
    }
  }

  async getConversationsByUser(req: AuthenticatedRequest, res: Response) {
    const hydrationStartedAt = Date.now();
    const client = resolveRequestClientClass(req);
    const userHash = hashTelemetryIdentifier(req.userId ?? null);
    let resultTag: 'success' | 'error' | 'unauthorized' = 'success';
    let hydratedCount = 0;
    let returnedCursor = 0;

    try {
      const userId = req.userId;

      if (!userId) {
        resultTag = 'unauthorized';
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      let conversations;
      const userEventCursor = await this.userEventStore.getLatestSequence(userId, 'conversation');
      returnedCursor = userEventCursor;

      const { source, sourceConversationId } = req.query;
      if (source && sourceConversationId) {
        const filters = {
          userId: userId,
          source: source as string,
          sourceConversationId: sourceConversationId as string
        };

        const conversation = await this.conversationAppService.getConversation(filters);
        conversations = conversation?.id
          ? [await this.conversationAppService.getConversationById(conversation.id, userId)]
          : [];
      } else {
        conversations = await this.conversationAppService.getConversationsByUserId(userId);
      }

      if (!conversations || conversations.length === 0) {
        this.loggerService.info('[ConversationController] Completed shell hydration', {
          client,
          domain: 'conversation',
          hydratedCount: 0,
          returnedCursor,
          durationMs: Date.now() - hydrationStartedAt,
          userHash,
          result: 'success',
        });
        res.status(200).json({
          conversations: [],
          continuation: {
            userEvents: {
              cursor: userEventCursor,
            },
          },
        });
        return;
      }

      hydratedCount = conversations.length;
      this.loggerService.info('[ConversationController] Completed shell hydration', {
        client,
        domain: 'conversation',
        hydratedCount,
        returnedCursor,
        durationMs: Date.now() - hydrationStartedAt,
        userHash,
        result: 'success',
      });
      res.status(200).json({
        conversations,
        continuation: {
          userEvents: {
            cursor: userEventCursor,
          },
        },
      });
    } catch (error) {
      resultTag = 'error';
      this.loggerService.error('[ConversationController] Conversation shell hydration failed', {
        client,
        domain: 'conversation',
        hydratedCount,
        returnedCursor,
        durationMs: Date.now() - hydrationStartedAt,
        userHash,
        error: error instanceof Error ? error.message : String(error),
      });
      this.loggerService.error('Error getting conversations:', error);
      res.status(500).json({ error: `An error occurred while getting the conversations: ${error}` });
    } finally {
      this.metricsService.recordHistogram('shell_hydration_duration_ms', Date.now() - hydrationStartedAt, {
        client,
        domain: 'conversation',
        result: resultTag,
      });
    }
  }

  async getConversationById(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const conversationId = req.params.conversationId as string;
      const conversationMatch = await this.conversationAppService.getConversation({
        id: conversationId,
        userId: req.userId,
      });

      if (!conversationMatch) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      const conversation = await this.conversationAppService.getConversationById(conversationId, req.userId);
      res.status(200).send(conversation);
    } catch (error) {
      this.loggerService.error('Error getting conversation:', error);
      res.status(500).json({ error: `An error occurred while getting the conversation: ${error}` });
    }
  }

  async setPin(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const input = ConversationPinRequest.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid pin update' });
    const { pinned, pinRevision, clientMutationId } = input.data;
    try {
      const dto = await this.conversationAppService.setPin(
        String(req.params.conversationId), req.userId, pinned, pinRevision, clientMutationId,
      );
      return res.json(dto);
    } catch (error) {
      if (error instanceof AppError) return res.status(error.statusCode).json(error.toJSON());
      return res.status(500).json({ error: 'Could not update the pin.' });
    }
  }

  async markConversationRead(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const conversationId = req.params.conversationId as string;
      const parseResult = MarkConversationReadRequestSchema.safeParse(req.body || {});
      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const result = await this.conversationAppService.markConversationRead(
        conversationId,
        req.userId,
        parseResult.data.readThroughSequence,
      );

      if (!result) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      res.status(200).json(result);
    } catch (error) {
      this.loggerService.error('Error marking conversation as read:', error);
      res.status(500).json({ error: `An error occurred while marking the conversation as read: ${error}` });
    }
  }

  async updateConversation(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const id = req.params.conversationId as string;

      const parseResult = UpdateConversationRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const { title, instructions, model, delegation, fresh, workUpdates } = parseResult.data;

      await this.conversationAppService.updateConversation(id, title, instructions, model, req.userId, delegation, ...chatPreferences(fresh, workUpdates));
      res.status(200).json({ message: "Conversation updated successfully" });
    } catch (error) {
      this.loggerService.error('Error updating conversation:', error);
      if (error instanceof AppError) { res.status(error.statusCode).json(error.toJSON()); return; }
      res.status(500).json({ error: `An error occurred while updating the conversation: ${error}` });
    }
  }

  async clearConversation(req: any, res: Response) {
    const conversationId = req.params.conversationId;
    const userId = req.userId;

    try {
      await this.conversationAppService.clearConversationContext(userId, conversationId);
      res.status(200).json({ message: "Conversation context cleared" });
    } catch (error) {
      this.loggerService.error('Error clearing conversation:', error);
      if (error instanceof AppError) { res.status(error.statusCode).json(error.toJSON()); return; }
      res.status(500).json({ error: `An error occurred while clearing the conversation: ${error}` });
    }
  }

  async updateConversationModel(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const conversationId = req.params.conversationId as string;
      const model = req.body.model;

      await this.conversationAppService.updateConversationModel(conversationId, model, req.userId);
      res.status(200).json({ message: "Conversation model updated successfully" });
    } catch (error) {
      this.loggerService.error('Error updating conversation model:', error);
      if (error instanceof AppError) { res.status(error.statusCode).json(error.toJSON()); return; }
      res.status(500).json({ error: `An error occurred while updating the conversation model: ${error}` });
    }
  }
}
