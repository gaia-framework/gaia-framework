import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { LocalAgentToolService } from "./LocalAgentToolService.js";
import { localAgentToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class LocalAgentTool extends BaseTool {
  id = "localAgent";
  description: string = "Local Agent tool";

  constructor(
    @inject(CoreTypes.LocalAgentToolService) private readonly localAgentService: LocalAgentToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: localAgentToolSchemas.local_agent_init_session,
        handler: (args: any, userId: string, conversationId?: string) => this.localAgentService.init(userId, conversationId, args),
      },
      {
        schema: localAgentToolSchemas.local_agent_list_sessions,
        handler: (_args: any, userId: string) => this.localAgentService.listSessionViews(userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_get_session_status,
        handler: (args: any, userId: string) => this.localAgentService.getSessionView(userId, args.sessionId),
      },
      {
        schema: localAgentToolSchemas.local_agent_mouse_move,
        approval: {
          mode: "always",
          approvalCategory: "local_agent_gui_input",
          summary: "Allow pointer input on this connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.mouseMove(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_take_screenshot,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.takeScreenshot(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_get_display_info,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.getDisplayInfo(userId, args.deviceId),
      },
      {
        schema: localAgentToolSchemas.local_agent_mouse_click,
        approval: {
          mode: "always",
          approvalCategory: "local_agent_gui_input",
          summary: "Allow pointer input on this connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.mouseClick(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_type_text,
        argumentDisplay: {
          fields: {
            text: { collapsed: true, label: "Text to type" },
          },
        },
        approval: {
          mode: "always",
          approvalCategory: "local_agent_gui_input",
          summary: "Allow keyboard input on this connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.typeText(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_keypress,
        approval: {
          mode: "always",
          approvalCategory: "local_agent_gui_input",
          summary: "Allow keyboard input on this connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.keypress(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_get_current_working_directory,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.getCurrentWorkingDirectory(userId, args.deviceId),
      },
      {
        schema: localAgentToolSchemas.local_agent_write_file,
        argumentDisplay: {
          fields: {
            content: { collapsed: true, label: "File content" },
          },
        },
        approval: {
          mode: "always",
          approvalCategory: "local_agent_file_write",
          summary: "Allow this file change on the connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.writeFile(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_read_file,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.readFile(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_list_files,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.listFiles(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_get_operating_system,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.getOperatingSystem(userId, args.deviceId),
      },
      {
        schema: localAgentToolSchemas.local_agent_get_directory_tree,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.getDirectoryTree(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_change_directory,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.localAgentService.changeDirectory(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_execute_shell_command,
        argumentDisplay: {
          fields: {
            command: { collapsed: true, label: "Shell command" },
          },
        },
        approval: {
          mode: "always",
          approvalCategory: "local_agent_shell",
          summary: "Allow this shell command on the connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.executeShellCommand(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_delete_file,
        approval: {
          mode: "always",
          approvalCategory: "local_agent_file_write",
          summary: "Allow this file change on the connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.deleteFile(args, userId),
      },
      {
        schema: localAgentToolSchemas.local_agent_move_file,
        approval: {
          mode: "always",
          approvalCategory: "local_agent_file_write",
          summary: "Allow this file change on the connected device",
        },
        handler: (args: any, userId: string) => this.localAgentService.moveFile(args, userId),
      },
    ];
  }

}
