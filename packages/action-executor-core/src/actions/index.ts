import path from 'node:path';
import fs from 'node:fs/promises';
import { ActionContext } from '../types.js';
import { assertPermission, getWorkingDirectory, safeWorkspacePathCanonical } from './paths.js';
import { executeBoundedShellCommand } from './shell.js';

export * from './gui.js';
export * from './shell.js';
export {
  assertPermission,
  getWorkingDirectory,
  normalizeRootDir,
  normalizeAllowedRoots,
  safeWorkspacePath,
  safeWorkspacePathCanonical,
} from './paths.js';

function responseAction(context: ActionContext, fallback: string): string {
  return context.action || fallback;
}

export async function writeFile(payload: any, context: ActionContext) {
  assertPermission(context.env, 'write');
  const absPath = await safeWorkspacePathCanonical(payload?.filePath ?? payload?.path, context.env);
  try {
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, payload.content);
    context.sendResp({ id: context.messageId, action: responseAction(context, 'write_file'), success: true, payload: { result: "File written successfully" } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'write_file'), success: false, error: error?.message || String(error) });
  }
}

export async function readFile(payload: any, context: ActionContext) {
  assertPermission(context.env, 'read');
  const absPath = await safeWorkspacePathCanonical(payload?.filePath ?? payload?.path, context.env);
  try {
    const content = await fs.readFile(absPath, 'utf8');
    context.sendResp({ id: context.messageId, action: responseAction(context, 'read_file'), success: true, payload: { content } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'read_file'), success: false, error: error?.message || String(error) });
  }
}

export async function listFiles(payload: any, context: ActionContext) {
  assertPermission(context.env, 'read');
  const absPath = await safeWorkspacePathCanonical(payload?.dirPath ?? payload?.path, context.env);
  try {
    const files = await fs.readdir(absPath);
    context.sendResp({ id: context.messageId, action: responseAction(context, 'list_files'), success: true, payload: { files } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'list_files'), success: false, error: error?.message || String(error) });
  }
}

export async function getCurrentWorkingDirectory(_: any, context: ActionContext) {
  assertPermission(context.env, 'read');
  const cwd = getWorkingDirectory(context.env);

  context.sendResp({
    id: context.messageId,
    action: responseAction(context, 'get_current_working_directory'),
    success: true,
    payload: { cwd },
  });
}

export async function getOperatingSystem(_: any, context: ActionContext) {
  assertPermission(context.env, 'read');
  context.sendResp({ id: context.messageId, action: responseAction(context, 'get_operating_system'), success: true, payload: { os: process.platform } });
}

export async function tree(payload: any, context: ActionContext) {
  assertPermission(context.env, 'read');
  const absPath = await safeWorkspacePathCanonical(payload?.dirPath ?? payload?.path, context.env);

  async function getTree(dir: string): Promise<any> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return Promise.all(entries.map(async entry => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return { name: entry.name, type: 'directory', children: await getTree(fullPath) };
      } else {
        return { name: entry.name, type: 'file' };
      }
    }));
  }

  try {
    const treeData = await getTree(absPath);
    context.sendResp({ id: context.messageId, action: responseAction(context, 'tree'), success: true, payload: { tree: treeData } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'tree'), success: false, error: error?.message || String(error) });
  }
}

export async function execCommand(payload: any, context: ActionContext) {
  assertPermission(context.env, 'shell');
  const dir = payload?.cwd
    ? await safeWorkspacePathCanonical(payload.cwd, context.env)
    : await safeWorkspacePathCanonical(undefined, context.env);
  const result = await executeBoundedShellCommand(payload?.command, dir, context.env);
  const success = !result.error && !result.timedOut && !result.cancelled && result.exitCode === 0;
  const error = success ? undefined : shellFailureMessage(result);
  context.sendResp({
    id: context.messageId,
    action: responseAction(context, 'exec'),
    success,
    payload: result,
    error,
  });
}

function shellFailureMessage(result: Awaited<ReturnType<typeof executeBoundedShellCommand>>): string {
  if (result.cancelled) return 'Shell command cancelled';
  if (result.timedOut) return 'Shell command timed out';
  return result.error ?? `Shell command exited with code ${result.exitCode ?? 'unknown'}`;
}

export async function changeDirectory(payload: any, context: ActionContext) {
  assertPermission(context.env, 'read');
  const absPath = await safeWorkspacePathCanonical(payload?.dirPath ?? payload?.path, context.env);
  try {
    const stat = await fs.stat(absPath);
    if (!stat.isDirectory()) throw new Error("Not a directory");
    context.env.workingDirectory = absPath;
    context.env.currentDir = undefined;
    context.sendResp({ id: context.messageId, action: responseAction(context, 'cd'), success: true, payload: { cwd: absPath } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'cd'), success: false, error: error?.message || String(error) });
  }
}

export async function deleteFile(payload: any, context: ActionContext) {
  assertPermission(context.env, 'write');
  const absPath = await safeWorkspacePathCanonical(payload?.filePath ?? payload?.path, context.env);
  try {
    await fs.unlink(absPath);
    context.sendResp({ id: context.messageId, action: responseAction(context, 'delete_file'), success: true, payload: { result: "File deleted successfully" } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'delete_file'), success: false, error: error?.message || String(error) });
  }
}

export async function moveFile(payload: any, context: ActionContext) {
  assertPermission(context.env, 'write');
  const src = await safeWorkspacePathCanonical(payload?.sourcePath, context.env);
  const dest = await safeWorkspacePathCanonical(payload?.destinationPath, context.env);
  try {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(src, dest);
    context.sendResp({ id: context.messageId, action: responseAction(context, 'move_file'), success: true, payload: { result: "File moved successfully" } });
  } catch (error: any) {
    context.sendResp({ id: context.messageId, action: responseAction(context, 'move_file'), success: false, error: error?.message || String(error) });
  }
}
