import { injectable } from 'inversify';
import { Worker } from 'node:worker_threads';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { DeskInput } from '../../../domain/models/Desk.js';
import type { DeskRenderer } from '../../../application/ports/providers/DeskRenderer.js';

const formats = {
  text: ['.txt', 'text/plain'],
  markdown: ['.md', 'text/markdown'],
  googleDoc: ['.txt', 'text/plain'],
  docx: ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
} as const;

@injectable()
export class PrivateDocumentRenderer implements DeskRenderer {
  async render(input: DeskInput, report = false) {
    const format = input.format ?? 'text';
    const [extension, mimeType] = formats[format];
    const name = input.title.toLowerCase().endsWith(extension) ? input.title : input.title + extension;
    const body = input.body ?? '';
    const bytes = format === 'docx' ? await this.word(input.title, body, report) : Buffer.from(body, 'utf8');

    return { bytes, name, mimeType };
  }

  private async word(title: string, body: string, report: boolean): Promise<Buffer> {
    if (body.length > 32000 || title.length > 200 || body.split('\n').length > 2000)
      throw new AppError(422, 'Reduce the number of paragraphs or the document length.');

    const workerUrl = new URL(import.meta.url.endsWith('.ts') ? './WordRenderer.ts' : './WordRenderer.js', import.meta.url);
    const worker = new Worker(workerUrl, {
      env: {}, execArgv: [], workerData: { kind: 'word', title, body, report },
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8 },
    });
    const failure = new AppError(503, 'Word export is unavailable. Choose text or try again later.');
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        timeout = setTimeout(() => reject(failure), 5000);
        worker.once('message', result => {
          if (!(result instanceof Uint8Array) || result.length > 1_000_000 || result[0] !== 80 || result[1] !== 75)
            reject(failure);
          else resolve(Buffer.from(result));
        });
        worker.once('error', () => reject(failure));
        worker.once('exit', () => reject(failure));
      });
    } finally {
      clearTimeout(timeout);
      await worker.terminate();
    }
  }
}
