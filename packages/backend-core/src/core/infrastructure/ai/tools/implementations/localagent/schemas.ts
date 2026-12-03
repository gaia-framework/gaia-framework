import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

const deviceIdProperty = {
  "type": "string",
  "description": "Optional connected device ID. Required when more than one owned online device supports this action.",
} as const;

export const localAgentToolSchemas = defineFunctionToolSchemas({
  local_agent_mouse_move: {
    "name": "local_agent_mouse_move",
    "description": "Move the mouse to the specified coordinates on the user's local machine. If displayId is provided, x/y are local to that display screenshot and the local agent applies the display bounds offset automatically.",
    "parameters": {
      "type": "object",
      "properties": {
        "x": { "type": "number", "description": "The x coordinate to move the mouse to" },
        "y": { "type": "number", "description": "The y coordinate to move the mouse to" },
        "displayId": { "type": "string", "description": "Optional display id from local_agent_take_screenshot or local_agent_get_display_info. When provided, x/y are display-local coordinates." },
        "deviceId": deviceIdProperty
      },
      "required": ["x", "y"],
    }
  },
  local_agent_mouse_click: {
    "name": "local_agent_mouse_click",
    "description": "Click the mouse at the specified coordinates on the user's local machine. If displayId is provided, x/y are local to that display screenshot and the local agent applies the display bounds offset automatically.",
    "parameters": {
      "type": "object",
      "properties": {
        "x": { "type": "number", "description": "The x coordinate to click at" },
        "y": { "type": "number", "description": "The y coordinate to click at" },
        "displayId": { "type": "string", "description": "Optional display id from local_agent_take_screenshot or local_agent_get_display_info. When provided, x/y are display-local coordinates." },
        "deviceId": deviceIdProperty
      },
      "required": ["x", "y"],
    }
  },
  local_agent_type_text: {
    "name": "local_agent_type_text",
    "description": "Type text into the currently focused control on the selected connected device.",
    "parameters": {
      "type": "object",
      "properties": {
        "text": { "type": "string", "description": "Text to type into the focused control" },
        "deviceId": deviceIdProperty
      },
      "required": ["text"],
    }
  },
  local_agent_keypress: {
    "name": "local_agent_keypress",
    "description": "Press one key or a key combination on the selected connected device.",
    "parameters": {
      "type": "object",
      "properties": {
        "keys": {
          "type": "array",
          "items": { "type": "string" },
          "description": "Keys to press together, such as [\"CTRL\", \"L\"]"
        },
        "deviceId": deviceIdProperty
      },
      "required": ["keys"],
    }
  },
  local_agent_init_session: {
    "name": "local_agent_init_session",
    "description": "Initialize a local agent actuator session. Returns a session ID for the user to connect with gaia agent start.",
    "parameters": {
      "type": "object",
      "properties": {
        "label": { "type": "string", "description": "Optional user-friendly label for the pending local agent session" },
        "expiresInMinutes": { "type": "number", "description": "Optional session expiry in minutes, capped at 1440" }
      }
    }
  },
  local_agent_list_sessions: {
    "name": "local_agent_list_sessions",
    "description": "List the user's local agent actuator sessions and connection status",
    "parameters": {}
  },
  local_agent_get_session_status: {
    "name": "local_agent_get_session_status",
    "description": "Get status and connection metadata for a local agent actuator session",
    "parameters": {
      "type": "object",
      "properties": {
        "sessionId": { "type": "string", "description": "The local agent session ID to inspect" }
      },
      "required": ["sessionId"]
    }
  },
  local_agent_take_screenshot: {
    "name": "local_agent_take_screenshot",
    "description": "Capture screenshot images using the connected local agent. By default returns one labeled image per display with each display's bounds and dimensions so mouse tools can use displayId with local coordinates.",
    "parameters": {
      "type": "object",
      "properties": {
        "mode": {
          "type": "string",
          "enum": ["all_displays", "primary", "display", "virtual"],
          "description": "Screenshot mode. all_displays returns one image per display with labels and bounds. primary captures only the primary display. display captures a specific displayId. virtual captures the combined virtual desktop."
        },
        "displayId": {
          "type": "string",
          "description": "Display id to capture when mode is display, such as display-1 or display-2."
        },
        "deviceId": deviceIdProperty
      }
    }
  },
  local_agent_get_display_info: {
    "name": "local_agent_get_display_info",
    "description": "Get information about connected local displays, including display ids, primary display, per-display bounds, dimensions, and virtual screen bounds.",
    "parameters": {
      "type": "object",
      "properties": { "deviceId": deviceIdProperty }
    }
  },
  local_agent_get_current_working_directory: {
    "name": "local_agent_get_current_working_directory",
    "description": "Get the current local-agent working directory",
    "parameters": {
      "type": "object",
      "properties": { "deviceId": deviceIdProperty }
    }
  },
  local_agent_write_file: {
    "name": "local_agent_write_file",
    "description": "Write a file under the local agent root directory",
    "parameters": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "The root-relative path to write" },
        "content": { "type": "string", "description": "The content to write" },
        "deviceId": deviceIdProperty
      },
      "required": ["path", "content"],
    }
  },
  local_agent_list_files: {
    "name": "local_agent_list_files",
    "description": "List files under the local agent root directory",
    "parameters": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "The root-relative directory path to list" },
        "deviceId": deviceIdProperty
      },
      "required": ["path"],
    }
  },
  local_agent_read_file: {
    "name": "local_agent_read_file",
    "description": "Read a file under the local agent root directory",
    "parameters": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "The root-relative path to read" },
        "deviceId": deviceIdProperty
      },
      "required": ["path"],
    }
  },
  local_agent_get_directory_tree: {
    "name": "local_agent_get_directory_tree",
    "description": "Get a directory tree under the local agent root directory",
    "parameters": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "The root-relative path to inspect" },
        "depth": { "type": "number", "description": "Reserved for future depth limiting" },
        "deviceId": deviceIdProperty
      },
      "required": ["path"],
    }
  },
  local_agent_change_directory: {
    "name": "local_agent_change_directory",
    "description": "Change the local agent current directory within its root",
    "parameters": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "The root-relative directory to use as cwd" },
        "deviceId": deviceIdProperty
      },
      "required": ["path"],
    }
  },
  local_agent_get_operating_system: {
    "name": "local_agent_get_operating_system",
    "description": "Get the operating system of the user's local machine",
    "parameters": {
      "type": "object",
      "properties": { "deviceId": deviceIdProperty }
    }
  },
  local_agent_execute_shell_command: {
    "name": "local_agent_execute_shell_command",
    "description": "Execute a shell command on the user's local machine within the local agent root",
    "parameters": {
      "type": "object",
      "properties": {
        "command": { "type": "string", "description": "The command to execute" },
        "cwd": { "type": "string", "description": "Optional root-relative working directory" },
        "deviceId": deviceIdProperty
      },
      "required": ["command"],
    }
  },
  local_agent_delete_file: {
    "name": "local_agent_delete_file",
    "description": "Delete a file under the local agent root directory",
    "parameters": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "The root-relative path to delete" },
        "deviceId": deviceIdProperty
      },
      "required": ["path"],
    }
  },
  local_agent_move_file: {
    "name": "local_agent_move_file",
    "description": "Move a file under the local agent root directory",
    "parameters": {
      "type": "object",
      "properties": {
        "sourcePath": { "type": "string", "description": "The root-relative source path" },
        "destinationPath": { "type": "string", "description": "The root-relative destination path" },
        "deviceId": deviceIdProperty
      },
      "required": ["sourcePath", "destinationPath"],
    }
  },
});
