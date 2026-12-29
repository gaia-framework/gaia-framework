import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaDto } from '@gaia-framework/browser-sdk';
import LayerEditor from './LayerEditor';
import { pickLayer } from './pickLayer';

const mediaService = vi.hoisted(() => ({ createLayerDocument: vi.fn() }));

vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService }) }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: 'owner' } }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('./layerDraft', () => ({ layerDraft: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./pickLayer', () => ({ pickLayer: vi.fn() }));
vi.mock('./LayerOutline', () => ({ default: () => null }));

describe('Layer editor gestures', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('commits the release position even if the mouse moves before the hit test completes', async () => {
    // jsdom has no SVG transforms. This image has one untransformed root layer.
    vi.stubGlobal('DOMMatrix', class {
      inverse() {
        return { a: 1, b: 0, c: 0, d: 1 };
      }
    });
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:preview';
      static revokeObjectURL = vi.fn();
    });
    mediaService.createLayerDocument.mockResolvedValue({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect id="artwork" width="50" height="50"/></svg>',
    });

    let select!: (index: number) => void;
    vi.mocked(pickLayer).mockReturnValueOnce(new Promise<number>(resolve => { select = resolve; }));
    const source = { id: 'poster', signedUrl: '/poster.png' } as MediaDto;
    render(<LayerEditor source={source} models={[]} layerDocumentId="prepared" onClose={vi.fn()} />);

    const surface = await screen.findByRole('button', { name: 'Select or move a layer' });
    const preview = screen.getByAltText('Edited layer preview');
    surface.setPointerCapture = vi.fn();
    vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
    function pointer(type: string, clientX: number) {
      const event = new Event(type, { bubbles: true });
      fireEvent(surface, Object.assign(event, { pointerId: 1, button: 0, isPrimary: true, clientX, clientY: 10 }));
    }

    pointer('pointerdown', 10);
    pointer('pointerup', 30);
    pointer('pointermove', 80);
    expect(pickLayer).toHaveBeenCalledTimes(1);
    await act(async () => select(0));

    expect(screen.getByLabelText('X offset')).toHaveValue(20);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText('X offset')).toHaveValue(0);
    fireEvent.click(screen.getByRole('button', { name: 'Original' }));
    expect(screen.getByRole('img', { name: 'Original before layer edits' })).toHaveAttribute('src', '/poster.png');
    expect(mediaService.createLayerDocument).toHaveBeenCalledExactlyOnceWith('poster', expect.any(AbortSignal), { layerDocumentId: 'prepared' });
  });
});
