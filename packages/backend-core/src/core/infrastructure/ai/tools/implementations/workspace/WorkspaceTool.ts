import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { WorkspaceToolService } from "./WorkspaceToolService.js";
import { workspaceToolSchemas } from "./schemas.js";
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';

@injectable()
export class WorkspaceTool extends BaseTool {
  id = "workspace";
  description: string = "Workspace tool";

  constructor(
    @inject(CoreTypes.WorkspaceToolService) private readonly workspaceToolService: WorkspaceToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: workspaceToolSchemas.workspace_run_start,
        handler: async (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.startRun(args, userId, conversationId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_artifacts_publish,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.publishArtifacts(args.runId, args.artifacts, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_run_finish,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.finishRun(args.runId, userId, context, args.error),
      },
      {
        schema: workspaceToolSchemas.workspace_run_status,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.getRunStatus(args.runId, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_exec,
        argumentDisplay: {
          fields: {
            command: { collapsed: true, label: "Command" },
          },
        },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.exec(args.runId, args.command, userId, context, args.cwd, args.async),
      },
      {
        schema: workspaceToolSchemas.workspace_command_status,
        handler: (args: { runId: string; commandId: string }, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.commandStatus(args.runId, args.commandId, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_command_output,
        handler: (args: { runId: string; commandId: string }, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.commandOutput(args.runId, args.commandId, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_command_cancel,
        handler: (args: { runId: string; commandId: string }, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.cancelCommand(args.runId, args.commandId, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_write_file,
        argumentDisplay: {
          fields: {
            content: { collapsed: true, label: "File content" },
          },
        },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.writeFile(args.runId, args.path, args.content, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_read_file,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.readFile(args.runId, args.path, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_list_files,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.listFiles(args.runId, args.path, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_tree,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.getDirectoryTree(args.runId, args.path, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_cd,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.changeDirectory(args.runId, args.path, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_delete_file,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.deleteFile(args.runId, args.path, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_move_file,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.moveFile(args.runId, args.sourcePath, args.destinationPath, userId, context),
      },
      {
        schema: workspaceToolSchemas.workspace_list_active_runs,
        handler: (_args: any, userId: string) => this.workspaceToolService.listActiveRuns(userId),
      },
      {
        schema: workspaceToolSchemas.workspace_git_clone,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.gitClone(args.runId, args.repoUrl, userId, context, args.branch, args.directory, args.cwd),
      },
      {
        schema: workspaceToolSchemas.workspace_git_fetch,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.gitFetch(args.runId, args.repoUrl, userId, context, args.branch, args.cwd),
      },
      {
        schema: workspaceToolSchemas.workspace_git_push,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.gitPush(args.runId, args.repoUrl, userId, context, args.branch, args.cwd),
      },
      {
        schema: workspaceToolSchemas.workspace_git_commit,
        argumentDisplay: {
          fields: {
            message: { collapsed: true, label: "Commit message" },
          },
        },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceToolService.gitCommit(args.runId, args.repoUrl, args.message, userId, context, args.cwd),
      },
      {
        schema: workspaceToolSchemas.workspace_git_config,
        argumentDisplay: {
          fields: {
            value: { collapsed: true, label: "Git config value" },
          },
        },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.gitConfig(args.runId, args.key, args.value, userId, context, args.cwd),
      },
      {
        schema: workspaceToolSchemas.workspace_get_operating_system,
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceToolService.getOperatingSystem(args.runId, userId, context),
      },
    ];
  }
}
