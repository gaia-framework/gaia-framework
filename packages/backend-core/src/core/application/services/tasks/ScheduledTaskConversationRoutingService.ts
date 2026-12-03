import { inject, injectable } from "inversify";
import { ConversationAppService } from "../conversations/ConversationAppService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ModelService } from "../../../domain/services/models/ModelService.js";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import CoreTypes from "../../../infrastructure/di/types.js";

@injectable()
export class ScheduledTaskConversationRoutingService {
  constructor(
    @inject(CoreTypes.ConversationAppService)
    private readonly conversationAppService: ConversationAppService,
    @inject(CoreTypes.TaskDefinitionRepository)
    private readonly taskDefinitionRepository: TaskDefinitionRepository,
    @inject(CoreTypes.ModelService)
    private readonly modelService: ModelService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async resolveConversation(task: TaskDefinition): Promise<string> {
    if (task.conversationRoutingPolicy === "reply_to_origin") {
      if (!task.originConversationId) {
        throw new Error("originConversationId is required for reply_to_origin routing");
      }

      const conversation = await this.conversationAppService.getConversationById(task.originConversationId);
      if (!conversation || conversation.userId !== task.userId) {
        throw new Error("Origin conversation not found or not owned by the scheduled task user");
      }

      return conversation.id!;
    }

    if (task.targetConversationId) {
      const conversation = await this.conversationAppService.getConversationById(task.targetConversationId);
      if (!conversation || conversation.userId !== task.userId) {
        throw new Error("Dedicated conversation not found or not owned by the scheduled task user");
      }

      return conversation.id!;
    }

    const originConversation = task.originConversationId
      ? await this.conversationAppService.getInternalConversationRoute(task.originConversationId)
      : undefined;
    const model = originConversation?.model ?? this.modelService.getDefaultModel();
    const sourceExternalProvider = originConversation?.source === 'discord'
      || originConversation?.source === 'slack'
      || originConversation?.source === 'telegram'
      ? originConversation.source
      : undefined;
    const createdConversation = await this.conversationAppService.createConversation({
      userId: task.userId,
      model,
      title: `Scheduled task ${task.id}`,
      source: originConversation?.source ?? "scheduled_task",
      sourceConversationId: originConversation?.sourceConversationId,
    }, undefined, {
      sourceServiceUserId: originConversation?.sourceServiceUserId ?? undefined,
      sourceExternalProvider,
    });

    task.targetConversationId = createdConversation.id;
    task.updatedAt = new Date();
    const updatedTask = await this.taskDefinitionRepository.update(task);
    task.version = updatedTask.version;

    this.loggerService.info("[ScheduledTaskConversationRoutingService] Created dedicated conversation for scheduled task", {
      taskId: task.id,
      conversationId: createdConversation.id,
      userId: task.userId,
    });

    return createdConversation.id;
  }
}
