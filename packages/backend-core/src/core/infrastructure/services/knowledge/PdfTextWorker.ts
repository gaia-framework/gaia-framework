import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { requiresPdfOcr } from './PdfScanDetection.js';

const input = workerData as {
  bytes: Uint8Array;
  maxPages: number;
  maxCharacters: number;
  mode?: 'text' | 'pageCount';
};
const packageRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const task = getDocument({
  data: new Uint8Array(input.bytes),
  useSystemFonts: false,
  // PDF.js validates URL-style trailing slashes, including for its Node file factories.
  standardFontDataUrl: join(packageRoot, 'standard_fonts').replaceAll('\\', '/') + '/',
  cMapUrl: join(packageRoot, 'cmaps').replaceAll('\\', '/') + '/',
  cMapPacked: true,
});

try {
  const pdf = await task.promise;
  if (pdf.numPages > input.maxPages) throw new Error('document_too_many_pages');

  const pages: { pageNumber: number; text: string }[] = [];
  let characters = 0;

  // Read and release one page at a time to keep extraction within the worker's memory bound.
  for (let pageNumber = 1; input.mode !== 'pageCount' && pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => {
        if (!('str' in item)) return '';

        const separator = item.hasEOL ? '\n' : ' ';
        return item.str + separator;
      })
      .join('')
      .trim();
    characters += text.length;

    if (characters > input.maxCharacters) throw new Error('document_too_much_text');
    if (await requiresPdfOcr(content, page)) throw new Error('document_ocr_required');

    pages.push({ pageNumber, text });
    page.cleanup();
  }

  parentPort?.postMessage({ pages, pageCount: pdf.numPages });
} catch (error) {
  const code =
    error instanceof Error && error.message.startsWith('document_') ? error.message : 'document_invalid_pdf';
  parentPort?.postMessage({ errorCode: code });
} finally {
  await task.destroy();
}
