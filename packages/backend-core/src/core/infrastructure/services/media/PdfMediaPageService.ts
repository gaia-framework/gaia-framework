import { Worker } from 'node:worker_threads';
import { injectable } from 'inversify';
import type { MediaPageService } from '../../../domain/ports/services/media/MediaPageService.js';

@injectable()
export class PdfMediaPageService implements MediaPageService {
  async selectPdfPages(dataUrl: string, pages: readonly number[], signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();

    if (!pages.length || pages.length > 10 || new Set(pages).size !== pages.length
      || pages.some(page => !Number.isSafeInteger(page) || page < 1 || page > 10000)) {
      throw new Error('Select one to ten distinct PDF page numbers');
    }

    const match = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);

    if (!match || match[1].length > 28_000_000) throw new Error('PDF page selection requires an available PDF under 20 MiB');

    const bytes = Buffer.from(match[1], 'base64');

    if (bytes.length > 20 * 1024 * 1024) throw new Error('PDF exceeds page selection input limit');

    // Parsing untrusted files has its own time and heap limits, off the request event loop.
    const worker = new Worker(new URL('./PdfMediaPageWorker.js', import.meta.url), {
      workerData: { bytes, pages }, resourceLimits: { maxOldGenerationSizeMb: 128 },
    });

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, output?: string) => {
        if (settled) return;

        settled = true;
        clearTimeout(timeout);
        signal.removeEventListener('abort', aborted);
        void worker.terminate();

        if (error) reject(error);
        else resolve(output!);
      };
      const aborted = () => finish(new Error('PDF page selection cancelled', { cause: signal.reason }));
      const timeout = setTimeout(() => finish(new Error('PDF page selection timed out')), 10000);

      signal.addEventListener('abort', aborted, { once: true });
      worker.once('error', () => finish(new Error('PDF page selection failed')));
      worker.once('exit', () => finish(new Error('PDF page selection ended without an excerpt')));
      worker.once('message', (value: unknown) => {
        if (typeof value !== 'string' || !value.startsWith('data:application/pdf;base64,') || value.length > 28_000_000) {
          finish(new Error('Requested PDF pages are unavailable'));
        } else finish(undefined, value);
      });

      if (signal.aborted) aborted();
    });
  }
}
