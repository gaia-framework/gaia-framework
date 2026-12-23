export interface WorkspaceToolCommand { action: string; payload: unknown }

function definedFields(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter(key => args[key] !== undefined).map(key => [key, args[key]]));
}

/** Both dispatch and recovery must hash a clone destination under the same field. */
export function workspaceClonePayload({ repoUrl, branch, directory, cwd }: Record<string, unknown>) {
  // Older tool callers supplied the root as the working directory. Keep the
  // default repo subdirectory instead of trying to clone over the workspace.
  const root = typeof cwd === 'string' && ['.', './', '/workspace', '/workspace/', '/workspace/.'].includes(cwd);
  const destination = directory || (root ? undefined : cwd);
  return { repoUrl, ...(branch ? { branch } : {}), ...(destination ? { directory: destination } : {}) };
}

export function workspaceToolCommand(name: string, args: Record<string, unknown>): WorkspaceToolCommand | undefined {
  // A guest delay receipt cannot prove that a human returned controller authority.
  if (name === 'workspace_gui_wait' && args.until !== undefined) return undefined;
  const commands: Record<string, WorkspaceToolCommand> = {
    workspace_exec: { action: 'exec', payload: { command: args.command, cwd: args.cwd, ...(args.async === true ? { async: true } : {}) } },
    workspace_artifacts_publish: { action: 'publish_artifacts', payload: { artifacts: args.artifacts } },
    workspace_command_status: { action: 'exec_status', payload: { commandId: args.commandId } },
    workspace_command_output: { action: 'exec_output', payload: { commandId: args.commandId } },
    workspace_command_cancel: { action: 'exec_cancel', payload: { commandId: args.commandId } },
    workspace_write_file: { action: 'write_file', payload: { filePath: args.path, content: args.content } },
    workspace_read_file: { action: 'read_file', payload: { filePath: args.path } },
    workspace_list_files: { action: 'list_files', payload: { dirPath: args.path } },
    workspace_tree: { action: 'tree', payload: { dirPath: args.path } },
    workspace_cd: { action: 'cd', payload: { dirPath: args.path } },
    workspace_delete_file: { action: 'delete_file', payload: { filePath: args.path } },
    workspace_move_file: { action: 'move_file', payload: { sourcePath: args.sourcePath, destinationPath: args.destinationPath } },
    workspace_git_clone: { action: 'git_clone', payload: workspaceClonePayload(args) },
    workspace_git_fetch: { action: 'git_fetch', payload: { repoUrl: args.repoUrl, ...definedFields(args, ['branch', 'cwd']) } },
    workspace_git_push: { action: 'git_push', payload: { repoUrl: args.repoUrl, ...truthyFields(args, ['branch', 'cwd']) } },
    workspace_git_commit: { action: 'git_commit', payload: { repoUrl: args.repoUrl, message: args.message, ...truthyFields(args, ['cwd']) } },
    workspace_git_config: { action: 'git_config', payload: { key: args.key, value: args.value, ...truthyFields(args, ['cwd']) } },
    workspace_get_operating_system: { action: 'get_operating_system', payload: {} },
    workspace_gui_click: { action: 'gui_click', payload: { x: args.x, y: args.y, button: args.button === undefined ? 1 : args.button } },
    workspace_gui_type: { action: 'gui_type', payload: { text: args.text } },
    workspace_gui_screenshot: { action: 'gui_screenshot', payload: {} },
    workspace_gui_get_display_info: { action: 'gui_display_info', payload: {} },
    workspace_gui_double_click: { action: 'gui_double_click', payload: { x: args.x, y: args.y } },
    workspace_gui_scroll: { action: 'gui_scroll', payload: { x: args.x, y: args.y, scroll_x: args.scroll_x ?? 0, scroll_y: args.scroll_y ?? 0 } },
    workspace_gui_drag: { action: 'gui_drag', payload: { path: args.path } },
    workspace_gui_move: { action: 'gui_move', payload: { x: args.x, y: args.y } },
    workspace_gui_keypress: { action: 'gui_keypress', payload: { keys: args.keys } },
    workspace_gui_wait: { action: 'gui_wait', payload: { ms: args.ms } },
  };
  return Object.hasOwn(commands, name) ? commands[name] : undefined;
}

function truthyFields(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter(key => Boolean(args[key])).map(key => [key, args[key]]));
}
