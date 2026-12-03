import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UseImageForEditButton from './UseImageForEditButton';
import ImageEditSelectionReceiver from '../InputArea/ImageEditSelectionReceiver';
const { getMedia, errorToast } = vi.hoisted(() => ({ getMedia: vi.fn(), errorToast: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService: { getMedia } }) }));
vi.mock('react-toastify', () => ({ toast: { error: errorToast } }));

function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}{location.search}{location.hash}</output>; }
describe('Use for edit selection', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });
  for (const initial of ['/', '/conversations/existing?view=chat#latest', '/library']) {
    it(`selects canonical bytes through the composer, preserves chat routing and consumes the request at ${initial}`, async () => {
      getMedia.mockResolvedValue({ id: 'saved-image', type: 'image', mimeType: 'image/png', signedUrl: '/delivery/temporary' });
      const onSelect = vi.fn();
      render(<MemoryRouter initialEntries={[initial]}><UseImageForEditButton mediaId="saved-image" /><ImageEditSelectionReceiver onSelect={onSelect} /><Location /></MemoryRouter>);
      fireEvent.click(screen.getByRole('button', { name: 'Use for edit' }));
      await waitFor(() => expect(onSelect).toHaveBeenCalledWith({ mediaId: 'saved-image', url: '/delivery/temporary' }));
      expect(screen.getByTestId('location').textContent).toBe(initial === '/library' ? '/' : initial);
      expect(onSelect).toHaveBeenCalledTimes(1);
    });
  }
  it('does not attach inaccessible media or replay a failed selection on navigation', async () => {
    getMedia.mockRejectedValue(new Error('not found')); const onSelect = vi.fn();
    render(<MemoryRouter><UseImageForEditButton mediaId="missing" /><ImageEditSelectionReceiver onSelect={onSelect} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Use for edit' }));
    await waitFor(() => expect(errorToast).toHaveBeenCalledTimes(1));
    expect(onSelect).not.toHaveBeenCalled();
  });
});
