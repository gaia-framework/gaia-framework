import { renderHook } from '@testing-library/react';
import type { ChangeEvent, ClipboardEvent } from 'react';
import { expect, it, vi } from 'vitest';
import { DraftEntry } from '../contexts/ComposerDrafts';
import { useFileAttachments } from './useFileAttachments';

it('reserves picker and pasted images in the originating chat while reads overlap', async () => {
  const first = new DraftEntry();
  const other = new DraftEntry();
  const { result, rerender } = renderHook(entry => useFileAttachments(entry), { initialProps: first });
  const file = new File(['fixture'], 'fixture.png', { type: 'image/png' });
  const picker = (files: File[]) => ({ target: { files } } as unknown as ChangeEvent<HTMLInputElement>);
  const paste = (count: number) => ({ clipboardData: { items: Array.from({ length: count }, () => ({
    type: file.type, getAsFile: () => file,
  })) } } as unknown as ClipboardEvent<HTMLTextAreaElement>);
  const reads = [result.current.handleAttachment(picker([file, file])), result.current.handlePaste(paste(3))];
  expect(first.get().reading).toBe(5);
  await result.current.handlePaste(paste(1));
  rerender(other);
  await Promise.all(reads);
  expect(other.get().files).toHaveLength(0);
  expect(first.get().files).toHaveLength(5);
  expect(first.get().reading).toBe(0);
  rerender(first);
  result.current.removeFile(0);
  const oversized = new File([], 'large.png');
  vi.spyOn(oversized, 'size', 'get').mockReturnValue(26 * 1024 * 1024);
  await result.current.handleAttachment(picker([oversized]));
  expect(first.get().files).toHaveLength(4);
});
