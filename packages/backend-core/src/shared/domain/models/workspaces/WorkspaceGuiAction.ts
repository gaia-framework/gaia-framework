export const WORKSPACE_GUI_INPUT_ACTIONS = ['gui_click', 'gui_double_click', 'gui_drag', 'gui_move',
  'gui_scroll', 'gui_type', 'gui_keypress'] as const;
export const WORKSPACE_GUI_OBSERVATION_ACTIONS = ['gui_screenshot', 'gui_display_info', 'gui_wait'] as const;
export type WorkspaceGuiInputAction = typeof WORKSPACE_GUI_INPUT_ACTIONS[number];
export type WorkspaceGuiObservationAction = typeof WORKSPACE_GUI_OBSERVATION_ACTIONS[number];
export type WorkspaceGuiAction = WorkspaceGuiInputAction | WorkspaceGuiObservationAction;

export function isWorkspaceGuiInputAction(action: string): action is WorkspaceGuiInputAction {
  return WORKSPACE_GUI_INPUT_ACTIONS.some(value => value === action);
}

export function isWorkspaceGuiObservationAction(action: string): action is WorkspaceGuiObservationAction {
  return WORKSPACE_GUI_OBSERVATION_ACTIONS.some(value => value === action);
}

export function isWorkspaceGuiAction(action: string): action is WorkspaceGuiAction {
  return isWorkspaceGuiInputAction(action) || isWorkspaceGuiObservationAction(action);
}
