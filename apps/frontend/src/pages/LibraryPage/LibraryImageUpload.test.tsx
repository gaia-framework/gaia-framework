import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import LibraryImageUpload from './LibraryImageUpload';

const uploadImage = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ mediaService: { uploadImage } }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
afterEach(() => vi.unstubAllGlobals());

it('saves chosen names and retries only the images that failed', async () => {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:preview'; }
    static revokeObjectURL() {}
  });
  uploadImage.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Storage unavailable')).mockResolvedValueOnce({});
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<LibraryImageUpload onSaved={onSaved} />);
  const files = ['uuid.png', 'companion.png'].map(name => new File(['data'], name, { type: 'image/png' }));
  await user.upload(screen.getByLabelText('Choose images to upload'), files);
  const [name] = screen.getAllByRole('textbox', { name: 'File name' });
  await user.clear(name);
  await user.type(name, 'Character sheet');
  await user.click(screen.getByRole('button', { name: 'Save to library' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable');
  expect(uploadImage).toHaveBeenNthCalledWith(1, files[0], expect.any(AbortSignal), 'Character sheet.png');
  await user.click(screen.getByRole('button', { name: 'Save to library' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(uploadImage).toHaveBeenCalledTimes(3);
  expect(uploadImage).toHaveBeenLastCalledWith(files[1], expect.any(AbortSignal), 'companion.png');
  expect(onSaved).toHaveBeenCalledTimes(2);
});
