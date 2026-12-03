import { constants } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function downloadMediaToFile(
  signedUrl: string,
  path: string,
  fetchMedia: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchMedia(signedUrl);
  if (!response.ok || !response.body) {
    throw new Error(`Media download failed (${response.status}).`);
  }

  const handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      handle.createWriteStream(),
    );
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  }
}
