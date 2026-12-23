import express from 'express';
import { ConversationController } from '../../controllers/conversations/ConversationController.js';
import { MessagesController } from '../../controllers/messages/MessagesController.js';
import { InteractiveStateController } from '../../controllers/messages/InteractiveStateController.js';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../di/types.js';

@injectable()
export class ConversationRouter {
  public router = express.Router();

  constructor(
    @inject(CoreTypes.ConversationController) private readonly conversationController: ConversationController,
    @inject(CoreTypes.MessagesController) private readonly messagesController: MessagesController,
    @inject(InteractiveStateController) private readonly interactiveState: InteractiveStateController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.post('/', (req, res, next) => this.conversationController.createConversation(req, res, next));
    this.router.get('/', (req, res) => this.conversationController.getConversationsByUser(req, res));
    this.router.get('/recall/preferences', (req, res) => this.conversationController.getConversationRecallPreference(req, res));
    this.router.patch('/recall/preferences', (req, res) => this.conversationController.updateConversationRecallPreference(req, res));
    this.router.get('/:conversationId', (req, res) => this.conversationController.getConversationById(req, res));
    this.router.put('/:conversationId/pin', (req, res) => this.conversationController.setPin(req, res));
    this.router.get('/:conversationId/messages/page', (req, res) => this.messagesController.page(req, res));
    this.router.post('/:conversationId/read', (req, res) => this.conversationController.markConversationRead(req, res));
    this.router.put('/:conversationId', (req, res) => this.conversationController.updateConversation(req, res));
    this.router.post('/:conversationId/clear', (req, res) => this.conversationController.clearConversation(req, res));
    this.router.patch('/:conversationId/model', (req, res) => this.conversationController.updateConversationModel(req, res));

    this.router.delete('/:conversationId', (req, res) => this.conversationController.deleteConversation(req, res));
    
    this.router.get('/:conversationId/messages', (req, res) => this.messagesController.getMessages(req, res));
    this.router.post('/:conversationId/messages', (req, res) => this.messagesController.addMessage(req, res));
    this.router.get('/:conversationId/messages/:messageId/interactive-state/:invocationId', (req, res) => this.interactiveState.handle(req, res));
    this.router.put('/:conversationId/messages/:messageId/interactive-state/:invocationId', (req, res) => this.interactiveState.handle(req, res));
  }
}
