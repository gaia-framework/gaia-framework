import { afterEach, expect, it, vi } from 'vitest';
import { convertFileToBase64 } from './fileUtils';

afterEach(() => vi.unstubAllGlobals());

it('converts admin attachment bytes to base64', async () => {
  expect(await convertFileToBase64(new File(['admin'], 'admin.txt')))
    .toEqual({ type: 'base64', data: btoa('admin') });
});

it('preserves the file reader failure rather than rejecting its event', async () => {
  const failure = new DOMException('Attachment unavailable', 'NotReadableError');
  class FailedReader {
    error = failure;
    onerror: (() => void) | null = null;
    readAsDataURL() { queueMicrotask(() => this.onerror?.()); }
  }
  vi.stubGlobal('FileReader', FailedReader);
  await expect(convertFileToBase64(new File([], 'unavailable.txt'))).rejects.toBe(failure);
});
