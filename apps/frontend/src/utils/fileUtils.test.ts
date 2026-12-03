import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertFileToBase64 } from './fileUtils';

describe('attachment file conversion', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['image/jpeg', 'image/jpeg'],
    ['', 'application/octet-stream'],
  ])('returns the file bytes and preserves or defaults the MIME type %j', async (type, expectedType) => {
    const result = await convertFileToBase64(new File(['attachment'], 'sample', { type }));
    expect(result).toEqual({ type: expectedType, data: btoa('attachment') });
  });

  for (const failure of [new DOMException('Read denied', 'NotReadableError'), null]) {
    it(`rejects with ${failure ? 'the reader error' : 'a diagnostic when the reader has no error'}`, async () => {
      class FailedReader {
        error = failure;
        onerror: (() => void) | null = null;
        readAsDataURL() { queueMicrotask(() => this.onerror?.()); }
      }
      vi.stubGlobal('FileReader', FailedReader);
      const conversion = convertFileToBase64(new File(['sample'], 'sample.txt'));
      if (failure) await expect(conversion).rejects.toBe(failure);
      else await expect(conversion).rejects.toThrow('Failed to read attachment.');
    });
  }
});
