import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceInputDraft } from './useVoiceInputDraft';

const upload = vi.hoisted(() => vi.fn());
vi.mock('../useServices', () => ({ useServices: () => ({ realtimeService: { uploadVoiceImage: upload } }) }));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const image = () => new File(['synthetic'], 'fixture.png', { type: 'image/png' });

describe('voice input upload and delivery lifetime', () => {
  beforeEach(() => upload.mockReset());

  it('uploads through HTTP, sends only media identity, and excludes simultaneous submissions', async () => {
    upload.mockResolvedValue({ mediaId: 'gaia-image' });
    const accepted = deferred<void>();
    const send = vi.fn(() => accepted.promise);
    const { result } = renderHook(() => useVoiceInputDraft('call-a', true, send));
    await act(() => result.current.attach([image()]));
    expect(upload).toHaveBeenCalledWith('call-a', expect.stringMatching(/^data:image\/png;base64,/), expect.any(AbortSignal));
    act(() => result.current.setText('Read the image'));
    let first!: Promise<void>;
    act(() => { first = result.current.submit(); void result.current.submit(); });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Read the image', ['gaia-image']);
    await act(async () => { accepted.resolve(); await first; });
    expect(result.current.text).toBe('');
    expect(result.current.images).toEqual([]);
  });

  it('fences an upload from an ended call and preserves the next call operation', async () => {
    const old = deferred<{ mediaId: string }>();
    const next = deferred<{ mediaId: string }>();
    upload.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => next.promise);
    const send = vi.fn();
    const { result, rerender } = renderHook(({ id }) => useVoiceInputDraft(id, true, send), { initialProps: { id: 'call-a' } });
    let first!: Promise<void>;
    act(() => { first = result.current.attach([image()]); void result.current.attach([image()]); });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const oldSignal = upload.mock.calls[0][2] as AbortSignal;
    rerender({ id: 'call-b' });
    expect(oldSignal.aborted).toBe(true);
    let second!: Promise<void>;
    act(() => { second = result.current.attach([image()]); });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    await act(async () => { old.resolve({ mediaId: 'obsolete' }); await first; });
    expect(result.current.images).toEqual([]);
    expect(result.current.busy).toBe(true);
    await act(async () => { next.resolve({ mediaId: 'current' }); await second; });
    expect(result.current.images.map(value => value.mediaId)).toEqual(['current']);
    expect(result.current.busy).toBe(false);
  });

  it('retains unconfirmed input without retry and cannot erase a later draft', async () => {
    const delivery = deferred<void>();
    const send = vi.fn(() => delivery.promise);
    const { result, rerender } = renderHook(({ ready }) => useVoiceInputDraft('call', ready, send), { initialProps: { ready: true } });
    act(() => result.current.setText('Original request'));
    let pending!: Promise<void>;
    act(() => { pending = result.current.submit(); });
    rerender({ ready: false });
    rerender({ ready: true });
    act(() => result.current.setText('Corrected request'));
    await act(async () => { delivery.resolve(); await pending; });
    expect(result.current.text).toBe('Corrected request');
    send.mockRejectedValueOnce(new Error('Connection lost'));
    await act(() => result.current.submit());
    expect(result.current.text).toBe('Corrected request');
    expect(result.current.error).toContain('not confirmed');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported, oversized and excessive images before uploading', async () => {
    const { result } = renderHook(() => useVoiceInputDraft('call', true, vi.fn()));
    await act(() => result.current.attach([new File(['text'], 'document.txt', { type: 'text/plain' })]));
    expect(result.current.error).toContain('8 MiB');
    await act(() => result.current.attach([new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })]));
    expect(result.current.error).toContain('8 MiB');
    await act(() => result.current.attach(Array.from({ length: 5 }, image)));
    expect(result.current.error).toContain('four');
    expect(upload).not.toHaveBeenCalled();
  });
});
