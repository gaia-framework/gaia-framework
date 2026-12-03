import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { PdfMediaPageService } from '../../../build/src/core/infrastructure/services/media/PdfMediaPageService.js';

describe('Authorized media PDF excerpts', () => {
  it('copies only selected pages in order without changing the original', async () => {
    const original = await PDFDocument.create();

    original.addPage([100, 200]);
    original.addPage([300, 400]);
    original.addPage([500, 600]);

    const bytes = await original.save();
    const url = `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`;
    const service = new PdfMediaPageService();
    const selected = await service.selectPdfPages(url, [3, 1], new AbortController().signal);
    const excerpt = await PDFDocument.load(Buffer.from(selected.split(',')[1], 'base64'));

    assert.deepEqual(excerpt.getPages().map(page => page.getWidth()), [500, 100]);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
    await assert.rejects(service.selectPdfPages(url, [4], new AbortController().signal), /unavailable/);
  });

  it('rejects malformed selections and cancellation before allocating a parser', async () => {
    const service = new PdfMediaPageService();

    for (const pages of [[], [0], [1, 1], [1.5], Array.from({ length: 11 }, (_, i) => i + 1)]) {
      await assert.rejects(service.selectPdfPages('data:application/pdf;base64,AA==', pages, new AbortController().signal));
    }

    await assert.rejects(service.selectPdfPages('https://not-a-pdf.invalid', [1], new AbortController().signal));
    await assert.rejects(service.selectPdfPages('data:application/pdf;base64,AA==', [1], AbortSignal.abort()));
  });
});
