import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVoiceComposerInput } from './useVoiceComposerInput';
import { voiceCallCoordinator } from '../../services/voice/VoiceCallCoordinator';

const upload = vi.hoisted(() => vi.fn());
vi.mock('../useServices', () => ({ useServices: () => ({ realtimeService: { uploadVoiceImage: upload } }) }));
const owner = {};
const image = { type: 'image/png', data: 'data:image/png;base64,c3ludGhldGlj' };
afterEach(() => { voiceCallCoordinator.release(owner); vi.resetAllMocks(); });
function admit(sendText = vi.fn().mockResolvedValue(undefined)) {
  voiceCallCoordinator.acquire(owner, () => voiceCallCoordinator.release(owner));
  voiceCallCoordinator.setInput(owner, { sessionId: 'call', conversationId: 'chat', ready: true, sendText });
  return sendText;
}
describe('composer routing to the admitted Live call', () => {
  it('accepts exactly 8 MiB accounting for padding and rejects a larger image before upload', async () => {
    const send = admit(); upload.mockResolvedValue({ mediaId: 'image' });
    const { result } = renderHook(() => useVoiceComposerInput('chat'));
    const file = (bytes: number) => ({ type: 'image/png', data: `data:image/png;base64,${Buffer.alloc(bytes).toString('base64')}` });
    await act(async () => expect(await result.current.send('', [file(8 * 1024 * 1024)], [])).toBe(true));
    await act(async () => expect(await result.current.send('', [file(8 * 1024 * 1024 + 1)], [])).toBe(false));
    expect(upload).toHaveBeenCalledOnce(); expect(send).toHaveBeenCalledOnce();
  });
  it('explains an oversized upload and preserves the draft without sending a command', async () => {
    const send = admit(); upload.mockRejectedValue(Object.assign(new Error('Voice request failed (413)'), { status: 413 }));
    const { result } = renderHook(() => useVoiceComposerInput('chat'));
    await act(async () => expect(await result.current.send('', [image], [])).toBe(false));
    expect(result.current.error).toContain('Your draft is still here');
    expect(result.current.busy).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it('sends image-only input as authorized media references and never invents user text', async () => {
    const send = admit(); upload.mockResolvedValue({ mediaId: 'image' });
    const { result } = renderHook(() => useVoiceComposerInput('chat'));
    await act(async () => expect(await result.current.send('', [image], [])).toBe(true));
    expect(send).toHaveBeenCalledWith('', ['image']);
    expect(upload).toHaveBeenCalledWith('call', image.data, expect.any(AbortSignal));
  });
  it('does not route another conversation or a late upload into a replacement call', async () => {
    const send = admit();
    let finish!: (value: { mediaId: string }) => void;
    upload.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(({ id }) => useVoiceComposerInput(id), { initialProps: { id: 'other' } });
    expect(result.current.active).toBe(false);
    rerender({ id: 'chat' });
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.send('', [image], []); });
    act(() => voiceCallCoordinator.release(owner));
    await act(async () => { finish({ mediaId: 'old' }); expect(await pending).toBe(false); });
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects invalid attachments before upload and fences concurrent sends', async () => {
    let done!: () => void;
    const send = admit(vi.fn(() => new Promise<void>(resolve => { done = resolve; })));
    const { result } = renderHook(() => useVoiceComposerInput('chat'));
    await act(async () => expect(await result.current.send('', [{ type: 'text/plain', data: 'document' }], [])).toBe(false));
    expect(upload).not.toHaveBeenCalled();
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.send('thanks', [], []); });
    await act(async () => expect(await result.current.send('thanks', [], [])).toBe(false));
    await act(async () => { done(); await pending; });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
