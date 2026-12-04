import { act, render, renderHook, waitFor } from '@testing-library/react';
import MessageList from '../components/Chat/Messages/MessageList';
import { afterEach, expect, it, vi } from 'vitest';
import { useConversationImageRecovery } from './useConversationImageRecovery';
const download = vi.hoisted(() => vi.fn());
vi.mock('./useServices', () => ({ useServices: () => ({ mediaService: { downloadImage: download } }) }));
afterEach(() => vi.restoreAllMocks());
it('uses authenticated image bytes, deduplicates recovery and releases object URLs on navigation', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recovered');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  download.mockResolvedValue({ ok: true, blob: async () => new Blob(['image'], { type: 'image/png' }) });
  const { result, rerender } = renderHook(({ id }) => useConversationImageRecovery(id), { initialProps: { id: 'chat' } });
  await act(async () => expect(await Promise.all([result.current('image'), result.current('image')])).toEqual(['blob:recovered', 'blob:recovered']));
  expect(download).toHaveBeenCalledTimes(1); expect(create).toHaveBeenCalledTimes(1);
  const signal = download.mock.calls[0][1];
  rerender({ id: 'next' }); expect(signal.aborted).toBe(true); expect(revoke).toHaveBeenCalledWith('blob:recovered');
});

it('loads a painted selection on the first render and restores fresh bytes on return to that chat', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:restored');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  download.mockResolvedValue({ ok: true, blob: async () => new Blob(['mask'], { type: 'image/png' }) });
  function Chat({ id }: { id: string }) {
    const resolve = useConversationImageRecovery(id);
    return <MessageList conversationId={id} onRefreshMediaUrl={resolve} messages={id === 'original' ? [
      { role: 'user', content: [{ type: 'image', mediaId: 'source', url: '/source.png',
        editSelection: { maskMediaId: 'mask', maskUrl: '/signed' } }] },
    ] : []} />;
  }
  const view = render(<Chat id="original" />);
  const overlayUrl = () => view.container.querySelector<HTMLElement>('.painted-selection-overlay')?.style.maskImage;
  await waitFor(() => expect(overlayUrl()).toContain('blob:first'));
  view.rerender(<Chat id="another" />);
  expect(revoke).toHaveBeenCalledWith('blob:first');
  expect(overlayUrl()).toBeUndefined();
  view.rerender(<Chat id="original" />);
  await waitFor(() => expect(overlayUrl()).toContain('blob:restored'));
});

it('accepts authenticated GIF bytes for conversation history recovery', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recovered-gif');
  download.mockResolvedValue({ ok: true, blob: async () => new Blob(['GIF89a'], { type: 'image/gif' }) });
  const { result } = renderHook(() => useConversationImageRecovery('chat'));

  await act(async () => expect(await result.current('animation')).toBe('blob:recovered-gif'));

  expect(download).toHaveBeenCalledWith('animation', expect.any(AbortSignal));
  expect(create).toHaveBeenCalledTimes(1);
});
