import { OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFOperatorList, PDFPageProxy, TextContent } from 'pdfjs-dist/types/src/display/api.js';

const imageOperations = new Set([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
]);
const marginFraction = 0.15;
const minimumScanCoverage = 0.7;

/** Detect image-only and page-sized raster pages without a body text layer, not OCR accuracy. */
export async function requiresPdfOcr(
  content: TextContent,
  page: PDFPageProxy,
): Promise<boolean> {
  const view = page.view;
  const text = content.items.filter((item) => 'str' in item && item.str.trim());
  const height = view[3] - view[1];
  const hasBodyText = text.some((item) => {
    if (!('str' in item)) return false;

    const position = (item.transform[5] - view[1]) / height;
    return position > marginFraction && position < 1 - marginFraction;
  });

  // Avoid decoding image operators on ordinary text/searchable-scan pages.
  if (hasBodyText) return false;

  const operators = await page.getOperatorList();
  if (text.length === 0) {
    return operators.fnArray.some((operation) => imageOperations.has(operation));
  }

  // A page-sized raster with only margin text is likely a scan with a digital stamp.
  // Keep searchable scans with body text, and text pages containing small logos.
  return hasPageSizedImage(operators, view);
}

function hasPageSizedImage(operators: PDFOperatorList, view: number[]): boolean {
  let transform: number[] = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];

  for (let index = 0; index < operators.fnArray.length; index++) {
    const operation = operators.fnArray[index];
    const args: unknown[] = operators.argsArray[index] ?? [];

    if (operation === OPS.save || operation === OPS.paintFormXObjectBegin) {
      stack.push(transform);
    }

    if (operation === OPS.transform) {
      transform = Util.transform(transform, args) as number[];
    } else if (operation === OPS.paintFormXObjectBegin && Array.isArray(args[0])) {
      transform = Util.transform(transform, args[0]) as number[];
    } else if (operation === OPS.restore || operation === OPS.paintFormXObjectEnd) {
      transform = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    } else if (imageOperations.has(operation) && imageCoverage(transform, view) >= minimumScanCoverage) {
      return true;
    }
  }

  return false;
}

function imageCoverage(matrix: number[], view: number[]): number {
  const [a, b, c, d, e, f] = matrix;
  const x = [e, e + a, e + c, e + a + c];
  const y = [f, f + b, f + d, f + b + d];
  const width = Math.max(0, Math.min(view[2], Math.max(...x)) - Math.max(view[0], Math.min(...x)));
  const height = Math.max(0, Math.min(view[3], Math.max(...y)) - Math.max(view[1], Math.min(...y)));

  return (width * height) / ((view[2] - view[0]) * (view[3] - view[1]));
}
