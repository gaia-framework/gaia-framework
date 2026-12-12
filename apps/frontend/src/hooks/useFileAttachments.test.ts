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
    kind: 'file', type: file.type, getAsFile: () => file,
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

it('reserves all six clips before reading and rejects a concurrent seventh without truncating the selection', async () => {
  const entry = new DraftEntry();
  const limits = { maxAttachments: 20, maxVideos: 6 };
  const { result } = renderHook(() => useFileAttachments(entry, limits));
  const clips = Array.from({ length: 6 }, (_, i) => new File([String(i)], i + '.mp4', { type: 'video/mp4' }));

  const pending = result.current.append(clips);
  expect(entry.get().reading).toBe(6);
  expect(await result.current.append([clips[0]])).toBe(false);
  expect(await pending).toBe(true);
  expect(entry.get().files.map(file => file.name)).toEqual(clips.map(clip => clip.name));
  expect(entry.get().reading).toBe(0);

  result.current.removeFile(0);
  expect(await result.current.append([clips[0]])).toBe(true);
  expect(entry.get().files).toHaveLength(6);
});
