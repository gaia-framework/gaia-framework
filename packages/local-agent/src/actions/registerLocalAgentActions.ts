import {
  ActionPermissions,
  ActionExecutorCore,
  changeDirectory,
  deleteFile,
  execCommand,
  getCurrentWorkingDirectory,
  getOperatingSystem,
  guiClick,
  guiDisplayInfo,
  guiDoubleClick,
  guiDrag,
  guiKeypress,
  guiMove,
  guiScreenshot,
  guiScroll,
  guiType,
  guiWait,
  listFiles,
  moveFile,
  readFile,
  tree,
  writeFile,
} from "@gaia-framework/action-executor-core";

export function registerLocalAgentActions(
  core: ActionExecutorCore,
  permissions: ActionPermissions = {},
): ActionExecutorCore {
  if (permissions.read !== false || permissions.write !== false) core.registerCapability({
    capability: "files",
    capabilityLabel: "Files",
    actions: [
      ...(permissions.read === false ? [] : [
        { action: "local_agent_read_file", label: "Read file", kind: "sensor" as const, handler: readFile },
        { action: "local_agent_list_files", label: "List files", kind: "sensor" as const, handler: listFiles },
        { action: "local_agent_get_directory_tree", label: "Directory tree", kind: "sensor" as const, handler: tree },
        { action: "local_agent_get_current_working_directory", label: "Current directory", kind: "sensor" as const, handler: getCurrentWorkingDirectory },
        { action: "local_agent_change_directory", label: "Change directory", kind: "actuator" as const, handler: changeDirectory },
      ]),
      ...(permissions.write === false ? [] : [
        { action: "local_agent_write_file", label: "Write file", kind: "actuator" as const, handler: writeFile },
        { action: "local_agent_delete_file", label: "Delete file", kind: "actuator" as const, handler: deleteFile },
        { action: "local_agent_move_file", label: "Move file", kind: "actuator" as const, handler: moveFile },
      ]),
    ],
  });

  if (permissions.read !== false || permissions.shell !== false) core.registerCapability({
    capability: "shell",
    capabilityLabel: "Shell",
    actions: [
      ...(permissions.read === false ? [] : [
        { action: "local_agent_get_operating_system", label: "Operating system", kind: "sensor" as const, handler: getOperatingSystem },
      ]),
      ...(permissions.shell === false ? [] : [
        { action: "local_agent_execute_shell_command", label: "Execute command", kind: "actuator" as const, handler: execCommand },
      ]),
    ],
  });

  if (permissions.gui !== false) core.registerCapability({
    capability: "gui",
    capabilityLabel: "GUI",
    actions: [
      { action: "gui_screenshot", label: "Screenshot", kind: "sensor", handler: guiScreenshot },
      { action: "gui_display_info", label: "Display info", kind: "sensor", handler: guiDisplayInfo },
      { action: "local_agent_take_screenshot", label: "Screenshot", kind: "sensor", handler: guiScreenshot },
      { action: "local_agent_get_display_info", label: "Display info", kind: "sensor", handler: guiDisplayInfo },
      { action: "gui_click", label: "Click", kind: "actuator", handler: guiClick },
      { action: "gui_type", label: "Type", kind: "actuator", handler: guiType },
      { action: "gui_double_click", label: "Double click", kind: "actuator", handler: guiDoubleClick },
      { action: "gui_drag", label: "Drag", kind: "actuator", handler: guiDrag },
      { action: "gui_move", label: "Move pointer", kind: "actuator", handler: guiMove },
      { action: "gui_keypress", label: "Key press", kind: "actuator", handler: guiKeypress },
      { action: "gui_wait", label: "Wait", kind: "actuator", handler: guiWait },
      { action: "gui_scroll", label: "Scroll", kind: "actuator", handler: guiScroll },
      { action: "local_agent_mouse_click", label: "Click", kind: "actuator", handler: guiClick },
      { action: "local_agent_mouse_move", label: "Move pointer", kind: "actuator", handler: guiMove },
      { action: "local_agent_type_text", label: "Type text", kind: "actuator", handler: guiType },
      { action: "local_agent_keypress", label: "Key press", kind: "actuator", handler: guiKeypress },
    ],
  });

  return core;
}
