import { MemoryActionService } from '../../../../../application/services/memory/MemoryActionService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { TaskDefinitionService } from "../../../../../application/services/tasks/TaskDefinitionService.js";
import { scheduledTaskToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class ScheduledTaskTool extends BaseTool {
  id = "scheduledTasks";
  description = "Scheduled task management tool";

  constructor(
    @inject(CoreTypes.TaskDefinitionService)
    private readonly taskDefinitionService: TaskDefinitionService,
    @inject(MemoryActionService) private readonly memoryActions?: MemoryActionService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: scheduledTaskToolSchemas.create_scheduled_task,
        argumentDisplay: {
          fields: {
            payload: { collapsed: true, label: "Task payload" },
          },
        },
        approval: {
          mode: 'allow', mandatoryWhen: raw => !!raw && typeof raw === 'object' && 'commitmentMemoryId' in raw,
          approvalCategory:'automation', preview:'exact', summary:'Schedule this reminder for the remembered commitment?',
        },
        handler: (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) => {
          const { commitmentMemoryId, ...payload } = args;
          if (!commitmentMemoryId) return this.taskDefinitionService.createTask(userId,payload,{conversationId});
          if (payload.executionMode !== 'message') throw new Error('A remembered commitment can schedule a reminder message');
          return this.memoryActions!.activate({ userId,conversationId,context,kind:'reminder',memoryId:commitmentMemoryId,payload,
            read:id => this.taskDefinitionService.recoverReservedTask!(id,userId),create:reservedId => this.taskDefinitionService.createTask(userId,payload,{conversationId,reservedId}) });
        },
      },
      {
        schema: scheduledTaskToolSchemas.update_scheduled_task,
        argumentDisplay: {
          fields: {
            payload: { collapsed: true, label: "Task payload" },
          },
        },
        handler: (args: any, userId: string, conversationId?: string) => this.taskDefinitionService.updateTask(args.taskId, userId, {
          conversationRoutingPolicy: args.conversationRoutingPolicy,
          deliveryChannels: args.deliveryChannels,
          schedule: args.schedule,
          payload: args.payload,
        }, { conversationId }),
      },
      {
        schema: scheduledTaskToolSchemas.list_scheduled_tasks,
        handler: (_args: any, userId: string) => this.taskDefinitionService.listTasks(userId),
      },
      {
        schema: scheduledTaskToolSchemas.get_scheduled_task,
        handler: (args: any, userId: string) => this.taskDefinitionService.getTask(args.taskId, userId),
      },
      {
        schema: scheduledTaskToolSchemas.pause_scheduled_task,
        handler: async (args: any, userId: string) => {
          await this.taskDefinitionService.pauseTask(args.taskId, userId);
          return { success: true, taskId: args.taskId, status: "paused" };
        },
      },
      {
        schema: scheduledTaskToolSchemas.resume_scheduled_task,
        handler: (args: any, userId: string) => this.taskDefinitionService.resumeTask(args.taskId, userId),
      },
      {
        schema: scheduledTaskToolSchemas.cancel_scheduled_task,
        handler: async (args: any, userId: string) => {
          await this.taskDefinitionService.cancelTask(args.taskId, userId);
          return { success: true, taskId: args.taskId, status: "cancelled" };
        },
      },
      {
        schema: scheduledTaskToolSchemas.delete_scheduled_task,
        handler: async (args: any, userId: string) => {
          await this.taskDefinitionService.deleteTask(args.taskId, userId);
          return { success: true, taskId: args.taskId, deleted: true };
        },
      },
      {
        schema: scheduledTaskToolSchemas.list_scheduled_task_executions,
        handler: (args: any, userId: string) => this.taskDefinitionService.listExecutions(args.taskId, userId),
      },
      {
        schema: scheduledTaskToolSchemas.get_scheduled_task_execution,
        handler: (args: any, userId: string) => this.taskDefinitionService.getExecution(args.taskId, args.executionId, userId),
      },
    ];
  }
}
