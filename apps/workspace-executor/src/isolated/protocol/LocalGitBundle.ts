/** Local Docker transfers bundles outside the 16 MiB JSON frame, one generation at a time. */
export interface LocalGitBundle { fileId: string; bytes: number; sha256: string }
export const MAX_LOCAL_BUNDLE_BYTES = 512 * 1024 * 1024;

export function localGitBundle(input: unknown): LocalGitBundle {
  const value = input as Partial<LocalGitBundle>;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['fileId', 'bytes', 'sha256'].includes(key))
    || typeof value.fileId !== 'string' || !/^[a-f0-9]{32}$/.test(value.fileId)
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)
    || typeof value.bytes !== 'number' || !Number.isSafeInteger(value.bytes)
    || value.bytes <= 0 || value.bytes > MAX_LOCAL_BUNDLE_BYTES) {
    throw new Error('Invalid local Docker Git bundle descriptor');
  }
  return { fileId: value.fileId, bytes: value.bytes, sha256: value.sha256 };
}
