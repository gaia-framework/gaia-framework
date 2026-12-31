import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ImageMaskEditor from './ImageMaskEditor';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('includes the model hint in the dialog description when provided', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const props = { sourceUrl: '/source.png', onApply: vi.fn(), onCancel: vi.fn() };
  const hint = 'GPT Image may change unpainted areas.';
  const view = render(<ImageMaskEditor {...props} selectionHint={hint} />);
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription(`Brush over the area to edit. ${hint}`);
  view.rerender(<ImageMaskEditor {...props} />);
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription('Brush over each area to change, including any reflections.');
});

it('keeps a pointer stroke intact if Space is pressed before the pointer is released', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const drawing = { clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() };
  const canvas: { getContext(id: '2d'): Pick<CanvasRenderingContext2D, keyof typeof drawing> | null } = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, 'getContext').mockReturnValue(drawing);
  render(<ImageMaskEditor sourceUrl="/source.png" onApply={vi.fn()} onCancel={vi.fn()} />);
  const image = screen.getByAltText('Original before masking');
  Object.defineProperties(image, { naturalWidth: { value: 64 }, naturalHeight: { value: 64 } });
  fireEvent.load(image);
  await waitFor(() => expect(screen.queryByText('Loading image…')).not.toBeInTheDocument());
  const stage = screen.getByRole('group', { name: 'Paint image selection' });
  stage.setPointerCapture = vi.fn();
  const pointer = { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 0, clientY: 0 };
  fireEvent.pointerDown(stage, pointer);
  expect(drawing.arc).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(stage, { key: ' ' });
  fireEvent.pointerMove(stage, { ...pointer, button: -1, clientX: 1 });
  fireEvent.pointerUp(stage, { ...pointer, buttons: 0 });
  expect(drawing.arc).toHaveBeenCalledTimes(1);
  expect(drawing.lineTo).toHaveBeenCalledTimes(1);
  const undo = screen.getByRole('button', { name: 'Undo stroke' });
  fireEvent.click(undo);
  expect(undo).toBeDisabled();
  fireEvent.keyDown(stage, { key: ' ' });
  expect(undo).toBeEnabled();
});
