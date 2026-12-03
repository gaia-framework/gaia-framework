/** Only these executor operations have a terminal result for the entire typed request. */
export const journaledWorkspaceGuiActivities = [
  'write_file', 'read_file', 'delete_file', 'move_file', 'list_files', 'tree', 'cd',
  'get_current_working_directory', 'get_operating_system', 'publish_artifacts',
  'exec_status', 'exec_output', 'exec_cancel', 'gui_screenshot', 'gui_wait', 'gui_display_info',
];

export function mayLeaveWorkspaceEffects(action: string): boolean {
  return !journaledWorkspaceGuiActivities.includes(action)
    && !['command_status', 'artifact_publication', 'github_commit_policy'].includes(action);
}

export interface WorkspaceGuiActivity {
  readonly operationId: string;
  readonly action: string;
  readonly requestHash: string;
}
