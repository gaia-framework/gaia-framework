import fs from 'node:fs/promises';
import path from 'node:path';

const IGNORED_DIRS = ['node_modules', 'dist', 'build', '.git', '.next', '.turbo', '.cache'];

export type TreeNode = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: TreeNode[];
};

export async function getDirectoryTree(
  dirPath: string,
  depth: number = Infinity,
  currentDepth: number = 0
): Promise<TreeNode[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });

  const result: TreeNode[] = [];

  for (const entry of entries) {
    if (IGNORED_DIRS.includes(entry.name)) continue;

    const fullPath = path.join(dirPath, entry.name);

    const node: TreeNode = {
      name: entry.name,
      path: fullPath,
      type: entry.isDirectory() ? 'directory' : 'file',
    };

    if (entry.isDirectory() && currentDepth < depth) {
      node.children = await getDirectoryTree(fullPath, depth, currentDepth + 1);
    }

    result.push(node);
  }

  return result;
}
