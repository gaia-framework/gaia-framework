import { parentPort, workerData } from 'node:worker_threads';
import { PDFDocument } from 'pdf-lib';

try {
  const input = workerData as { bytes: Uint8Array; pages: number[] };
  const original = await PDFDocument.load(input.bytes, { updateMetadata: false, throwOnInvalidObject: true });

  if (original.isEncrypted || input.pages.some(page => page > original.getPageCount())) throw new Error('Unavailable page');

  const excerpt = await PDFDocument.create();

  for (const page of await excerpt.copyPages(original, input.pages.map(page => page - 1))) excerpt.addPage(page);

  const bytes = await excerpt.save();

  if (bytes.length > 20 * 1024 * 1024) throw new Error('Excerpt exceeds limit');

  parentPort?.postMessage(`data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`);
} catch {
  parentPort?.postMessage(null);
}
