import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { WorkspaceGuiToolService } from "./WorkspaceGuiToolService.js";
import { workspaceGuiToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class WorkspaceGuiTool extends BaseTool {
  id = "workspace_gui";
  description: string = "Workspace GUI tool for mouse, keyboard, and screenshots";

  constructor(
    @inject(CoreTypes.WorkspaceGuiToolService) private readonly workspaceGuiToolService: WorkspaceGuiToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: workspaceGuiToolSchemas.workspace_gui_run_start,
        handler: async (_args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceGuiToolService.startGuiRun(userId, conversationId, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_click,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.click(args.runId, args.x, args.y, args.button, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_type,
        argumentDisplay: {
          fields: {
            text: { collapsed: true, label: "Typed text" },
          },
        },
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.type(args.runId, args.text, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_screenshot,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.screenshot(args.runId, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_get_display_info,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.displayInfo(args.runId, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_double_click,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.doubleClick(args.runId, args.x, args.y, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_scroll,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.scroll(args.runId, args.x, args.y, args.scroll_x, args.scroll_y, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_drag,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.drag(args.runId, args.path, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_move,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.move(args.runId, args.x, args.y, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_keypress,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.keypress(args.runId, args.keys, context),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_wait,
        handler: (args: any, _userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.workspaceGuiToolService.wait(args.runId, args.ms, context, args.until),
      },
      {
        schema: workspaceGuiToolSchemas.workspace_gui_get_vnc_password,
        handler: async (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.workspaceGuiToolService.getVncPassword(args.runId, userId, context),
      },
    ];
  }
}
