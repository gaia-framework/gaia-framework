import { posix } from 'node:path';

// The checkout archive contains only regular files with repository-relative names.
// Reject invalid paths before handing them to the compiler or the preview server.
export function projectPath(file: unknown) {
  if (
    typeof file !== 'string' ||
    file.length > 511 ||
    /[\\:]/.test(file) ||
    Array.from(file).some((ch) => ch.codePointAt(0)! < 32) ||
    file.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error('Invalid project file');
  }
  return posix.join('/work', file);
}
