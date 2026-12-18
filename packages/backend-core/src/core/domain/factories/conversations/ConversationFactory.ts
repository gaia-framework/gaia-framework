import { ConversationDto } from "../../../application/dtos/conversations/responses/ConversationDto.js";
import { Conversation } from "../../models/conversation/Conversation.js";

export class ConversationFactory {
  static create(data: Conversation): Conversation {
    const createdAt = data.createdAt || new Date();

    return {
      ...data,
      createdAt,
      lastActivityAt: data.lastActivityAt || createdAt,
    }
  }

  static fromDto(dto: ConversationDto): Conversation {
    const createdAt = dto.createdAt || new Date();

    return {
      ...dto,
      createdAt,
      lastActivityAt: dto.lastActivityAt || createdAt,
    }
  }

  static toDto(conversation: Conversation): ConversationDto {
    return {
      id: conversation.id,
      ...(conversation.workUpdates !== undefined && { workUpdates: conversation.workUpdates }),
      fresh: conversation.fresh,
      delegation: conversation.delegation,
      title: conversation.title,
      createdAt: conversation.createdAt,
      lastActivityAt: conversation.lastActivityAt,
      lastActivityType: conversation.lastActivityType,
      summaryVersion: conversation.summaryVersion,
      lastReadMessageSequence: conversation.lastReadMessageSequence,
      latestMessageSequence: conversation.latestMessageSequence,
      hasUnread: conversation.hasUnread,
      userId: conversation.userId,
      model: conversation.model,
      settings: conversation.settings,
      assistantId: conversation.assistantId,
      projectId: conversation.projectId,
      instructions: conversation.instructions,
      tools: conversation.tools,
      source: conversation.source,
      sourceConversationId: conversation.sourceConversationId
    };
  }

  static toDomain(data: Conversation): Conversation {
    return {
      id: data.id,
      ...(data.workUpdates !== undefined && { workUpdates: data.workUpdates }),
      fresh: data.fresh,
      delegation: data.delegation,
      purpose: data.purpose,
      title: data.title,
      userId: data.userId,
      model: data.model,
      createdAt: data.createdAt,
      lastActivityAt: data.lastActivityAt,
      lastActivityType: data.lastActivityType,
      summaryVersion: data.summaryVersion,
      lastReadMessageSequence: data.lastReadMessageSequence,
      latestMessageSequence: data.latestMessageSequence,
      hasUnread: data.hasUnread,
      assistantId: data.assistantId,
      projectId: data.projectId,
      instructionsId: data.instructionsId,
      instructions: data.instructions,
      settings: data.settings,
      tools: data.tools,
      source: data.source,
      sourceConversationId: data.sourceConversationId,
      sourceServiceUserId: data.sourceServiceUserId,
    }
  }
}
