import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { MessageAppService } from "../../../../../application/services/messages/MessageAppService.js";
import CoreTypes from "../../../../di/types.js";
import { ConversationService } from "../../../../../domain/services/conversations/ConversationService.js";
import { AddMessageRequestSchema } from "../../requests/messages/AddMessageRequestSchema.js";
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import type { MessageContentInput } from "../../../../../domain/models/messages/Message.js";
import { AppError } from '../../../../../../shared/types/errorTypes.js';

@injectable()
export class MessagesController {
  constructor(
    @inject(CoreTypes.MessageAppService) private readonly messageAppService: MessageAppService,
    @inject(CoreTypes.ConversationService) private readonly conversationService: ConversationService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) {
  }

  async getMessages(req: AuthenticatedRequest, res: Response) {
    try {
      const filters = req.query || {};
      const conversationId = req.params.conversationId as string;
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      this.loggerService.info(`Message filters: ${JSON.stringify(filters)}`);

      const conversation = await this.conversationService.getConversationById(conversationId);
      if (!conversation) {
        res.status(404).send({ message: 'Conversation not found' });
        return;
      }

      if (conversation.userId !== userId) {
        res.status(403).send({ message: 'Not authorized to access this conversation' });
        return;
      }

      const messages = await this.messageAppService.getMessages(conversationId, filters, userId);
      res.json(messages);
    }
    catch (error) {
      this.loggerService.error('Error getting messages:', error);
      res.status(500).json({ error: 'An error occurred while getting messages' });
    }
  }

  async addMessage(req: AuthenticatedRequest, res: Response) {
    try {
      const conversationId = req.params.conversationId as string;
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const parseResult = AddMessageRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const conversation = await this.conversationService.getConversationById(conversationId);
      if (!conversation) {
        res.status(404).send({ message: 'Conversation not found' });
        return;
      }

      if (conversation.userId !== userId) {
        res.status(403).send({ message: 'Not authorized to access this conversation' });
        return;
      }

      const content = parseResult.data.content as MessageContentInput[];

      await this.messageAppService.saveMessage({
        role: 'user',
        content,
        conversationId
      }, userId);

      res.status(200).send();
    } catch (error) {
      this.loggerService.error('Error adding message:', error);
      if (error instanceof AppError) { res.status(error.statusCode).json(error.toJSON()); return; }
      res.status(500).json({ error: 'An error occurred while adding message' });
    }
  }
}
