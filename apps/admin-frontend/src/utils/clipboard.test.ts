import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'react-toastify';
import { copyTextToClipboard } from './clipboard';

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe('Admin clipboard feedback', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it('waits for the clipboard to confirm before showing success', async () => {
    let resolve!: () => void;
    const writeText = vi.fn(() => new Promise<void>(done => { resolve = done; }));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const result = copyTextToClipboard('synthetic-user-id', 'User ID copied!');
    expect(writeText).toHaveBeenCalledWith('synthetic-user-id');
    expect(toast.success).not.toHaveBeenCalled();
    resolve();
    await result;
    expect(toast.success).toHaveBeenCalledWith('User ID copied!');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([undefined, { writeText: () => Promise.reject(new Error('Permission denied')) }])('handles unavailable or rejected clipboard access', async clipboard => {
    vi.stubGlobal('navigator', { clipboard });
    await expect(copyTextToClipboard('synthetic-key', 'Copied to clipboard')).resolves.toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith('Could not copy to clipboard. Select and copy the value manually.');
    expect(toast.success).not.toHaveBeenCalled();
  });
});
