import { fireEvent, render, screen, waitFor, cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import MyVoices from './MyVoices';

const mocks = vi.hoisted(() => ({
  listOwnedVoices: vi.fn(),
  cloningCapabilities: vi.fn(),
  cloneVoice: vi.fn(),
  deleteVoice: vi.fn(),
  setCurrentVoice: vi.fn(),
  setSettings: vi.fn(),
  refreshVoices: vi.fn(),
}));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ voiceService: mocks }) }));
vi.mock('../../hooks/useSettings', () => ({
  useSettings: () => ({ setSettings: mocks.setSettings }),
}));
vi.mock('../../hooks/useVoices', () => ({ default: () => mocks }));
vi.mock('../../components/Modals/TestVoiceModal', () => ({ default: () => null }));
vi.mock('../../components/Modals/CloneVoiceModal', () => ({
  default: ({
    onSave,
    loading,
    error,
  }: {
    error?: string;
    loading: boolean;
    onSave: (
      name: string,
      description: string,
      labels: undefined,
      provider: string,
      file: File,
    ) => void;
  }) => (
    <div role="dialog" aria-label="Clone voice">
      {error && <p role="alert">{error}</p>}
      <button
        disabled={loading}
        onClick={() =>
          onSave('Personal', '', undefined, 'elevenlabs', new File(['sample'], 'sample.webm'))
        }
      >
        Submit clone
      </button>
    </div>
  ),
}));

describe('My voices', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.listOwnedVoices.mockResolvedValue({ voices: [] });
    mocks.cloningCapabilities.mockResolvedValue({ available: false, provider: 'elevenlabs' });
    mocks.refreshVoices.mockResolvedValue([]);
  });
  afterEach(cleanup);

  it.each(['{Enter}', ' '])('opens voice creation with the keyboard using %s', async (key) => {
    mocks.cloningCapabilities.mockResolvedValue({ available: true, provider: 'elevenlabs' });
    const user = userEvent.setup();
    render(<MyVoices />);
    (await screen.findByRole('button', { name: 'Clone your voice' })).focus();
    await user.keyboard(key);
    expect(screen.getByRole('dialog', { name: 'Clone voice' })).toBeVisible();
  });

  it('keeps the deployment limit visible and permits a deliberate retry', async () => {
    mocks.cloningCapabilities.mockResolvedValue({ available: true, provider: 'elevenlabs' });
    const limit = 'Voice upload exceeds configured limits: 50 sample bytes.';
    mocks.cloneVoice.mockRejectedValueOnce(new Error(limit));
    mocks.cloneVoice.mockResolvedValueOnce({ id: 'mine', name: 'Personal', provider: 'elevenlabs' });
    render(<MyVoices />);
    fireEvent.click(await screen.findByRole('button', { name: 'Clone your voice' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Submit clone' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(limit);
    expect(mocks.cloneVoice).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog.getByRole('button', { name: 'Submit clone' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.cloneVoice).toHaveBeenCalledTimes(2);
  });

  it('hides creation when disabled while retaining the personal voice list', async () => {
    mocks.listOwnedVoices.mockResolvedValue({
      voices: [{ id: 'mine', name: 'Existing', provider: 'elevenlabs' }],
    });

    render(<MyVoices />);

    expect(await screen.findByText('Existing')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clone your voice' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use for read-aloud' })).toBeInTheDocument();
  });

  it.each(['disabled', 'failed'])(
    'clears stale creation availability after a %s capability refresh and failed list',
    async (outcome) => {
      mocks.cloningCapabilities.mockResolvedValueOnce({ available: true, provider: 'elevenlabs' });
      mocks.listOwnedVoices.mockResolvedValueOnce({
        voices: [{ id: 'mine', name: 'Existing', provider: 'elevenlabs' }],
      });
      render(<MyVoices />);
      await screen.findByRole('button', { name: 'Clone your voice' });

      mocks.listOwnedVoices.mockRejectedValueOnce(new Error('list unavailable'));
      if (outcome === 'failed') {
        mocks.cloningCapabilities.mockRejectedValueOnce(new Error('capability unavailable'));
      } else {
        mocks.cloningCapabilities.mockResolvedValueOnce({ available: false, provider: 'elevenlabs' });
      }
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

      expect(screen.queryByRole('button', { name: 'Clone your voice' })).not.toBeInTheDocument();
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your voices');
      expect(screen.getByText('Existing')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Use for read-aloud' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Clone your voice' })).not.toBeInTheDocument();

      mocks.cloningCapabilities.mockResolvedValueOnce({ available: true, provider: 'elevenlabs' });
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

      expect(await screen.findByRole('button', { name: 'Clone your voice' })).toBeEnabled();
      expect(mocks.cloneVoice).not.toHaveBeenCalled();
    },
  );

  it('keeps a failed deletion visible inside the confirmation dialog and retains the voice', async () => {
    mocks.listOwnedVoices.mockResolvedValue({
      voices: [{ id: 'mine', name: 'Existing', provider: 'elevenlabs' }],
    });
    mocks.deleteVoice.mockRejectedValue(new Error('offline'));
    render(<MyVoices />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete voice' }),
    );

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'Could not confirm deletion',
    );
    expect(screen.getByText('Existing')).toBeInTheDocument();
    expect(mocks.deleteVoice).toHaveBeenCalledExactlyOnceWith('mine');
  });

  it('selects and persists a confirmed clone even if voice discovery cannot refresh', async () => {
    mocks.cloningCapabilities.mockResolvedValue({ available: true, provider: 'elevenlabs' });
    mocks.cloneVoice.mockResolvedValue({ id: 'new', name: 'Personal', provider: 'elevenlabs' });
    mocks.refreshVoices.mockRejectedValue(new Error('offline'));
    render(<MyVoices />);
    fireEvent.click(await screen.findByRole('button', { name: 'Clone your voice' }));

    fireEvent.click(screen.getByRole('button', { name: 'Submit clone' }));

    await waitFor(() =>
      expect(mocks.setCurrentVoice).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Personal', platform: 'elevenlabs' }),
      ),
    );
    expect(mocks.setSettings).toHaveBeenCalledOnce();
    expect(mocks.cloneVoice).toHaveBeenCalledOnce();
    expect(await screen.findByText(/Voice created and selected/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit clone' })).not.toBeInTheDocument();
  });
});
