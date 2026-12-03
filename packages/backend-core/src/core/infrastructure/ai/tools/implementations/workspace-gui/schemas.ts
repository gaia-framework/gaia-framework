import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const workspaceGuiToolSchemas = defineFunctionToolSchemas({
  workspace_gui_run_start: {
    "name": "workspace_gui_run_start",
    "description": "Start a GUI workspace run for visual automation. Returns version, runId and status for subsequent workspace actions. This does not provide connection credentials or authenticated human GUI access.",
    "parameters": {
      "type": "object",
      "properties": {
        "userId": { "type": "string" },
        "conversationId": { "type": "string" }
      },
      "required": ["userId"]
    }
  },
  workspace_gui_click: {
    "name": "workspace_gui_click",
    "description": "Simulate a mouse click at the given coordinates in the GUI workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "x": { "type": "integer", "description": "X coordinate" },
        "y": { "type": "integer", "description": "Y coordinate" },
        "button": { "type": "integer", "description": "Mouse button (default 1)" }
      },
      "required": ["runId", "x", "y"]
    }
  },
  workspace_gui_type: {
    "name": "workspace_gui_type",
    "description": "Type text into the currently focused window in the GUI workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "text": { "type": "string", "description": "Text to type" }
      },
      "required": ["runId", "text"]
    }
  },
  workspace_gui_screenshot: {
    "name": "workspace_gui_screenshot",
    "description": "Take a screenshot of the GUI workspace and return it as a base64-encoded PNG.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" }
      },
      "required": ["runId"]
    }
  },
  workspace_gui_get_display_info: {
    "name": "workspace_gui_get_display_info",
    "description": "Get information about the GUI workspace display, such as resolution.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" }
      },
      "required": ["runId"]
    }
  },
  workspace_gui_double_click: {
    "name": "workspace_gui_double_click",
    "description": "Simulate a double mouse click at the given coordinates in the GUI workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "x": { "type": "integer" },
        "y": { "type": "integer" }
      },
      "required": ["runId", "x", "y"]
    }
  },
  workspace_gui_scroll: {
    "name": "workspace_gui_scroll",
    "description": "Scroll at the given coordinates in the GUI workspace. On a dedicated Linux Computer, use 50 units per wheel tick and at most 100 units per axis in either direction. For a full page, use workspace_gui_keypress with Page_Down or Page_Up.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "x": { "type": "integer" },
        "y": { "type": "integer" },
        "scroll_x": { "type": "integer", "description": "Horizontal scroll units. Positive moves right. Use 0 for vertical-only scrolling." },
        "scroll_y": { "type": "integer", "description": "Vertical scroll units. Positive moves down. Use 0 for horizontal-only scrolling." }
      },
      "required": ["runId", "x", "y"]
    }
  },
  workspace_gui_drag: {
    "name": "workspace_gui_drag",
    "description": "Simulate a mouse drag along a path in the GUI workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "path": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "x": { "type": "integer" },
              "y": { "type": "integer" }
            },
            "required": ["x", "y"]
          }
        }
      },
      "required": ["runId", "path"]
    }
  },
  workspace_gui_move: {
    "name": "workspace_gui_move",
    "description": "Move the mouse to the given coordinates in the GUI workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "x": { "type": "integer" },
        "y": { "type": "integer" }
      },
      "required": ["runId", "x", "y"]
    }
  },
  workspace_gui_keypress: {
    "name": "workspace_gui_keypress",
    "description": "Press one key or a chord. On a Linux Computer desktop use case-sensitive X11 key names: [\"ctrl\", \"l\"] for the address bar, [\"Return\"] for Enter. Use workspace_gui_type for literal text.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "keys": {
          "type": "array",
          "items": { "type": "string" }
        }
      },
      "required": ["runId", "keys"]
    }
  },
  workspace_gui_wait: {
    "name": "workspace_gui_wait",
    "description": "Wait in the GUI workspace. With until=run_control, arm a bounded backend observation before or during human control and wait for explicit handback to this same running Run with no pending input. Returns run_control or timed_out; initial Run control alone does not complete it. This does not pause shell commands or other model actions, grant future input authority, or take control automatically.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "ms": { "type": "integer", "description": "Milliseconds to wait; control handback mode requires 1 through 300000" },
        "until": { "type": "string", "enum": ["run_control"], "description": "Optional: await an explicit human-to-Run control handoff. Omit for the existing timed GUI wait." }
      },
      "required": ["runId", "ms"]
    }
  },
  workspace_gui_get_vnc_password: {
    "name": "workspace_gui_get_vnc_password",
    "description": "Deprecated compatibility function. GUI connection credentials are not available through AI tools; an authorized request returns a non-retryable, not-executed unavailable outcome. This does not revoke existing credentials or provide human GUI access.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" }
      },
      "required": ["runId"]
    }
  },
});
