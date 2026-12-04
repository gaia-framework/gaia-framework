import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PaintedAreaActions from './PaintedAreaActions';

const { downloadImage } = vi.hoisted(() => ({ downloadImage: vi.fn() }));
const mediaService = { downloadImage };
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService }) }));
vi.mock('./ImageMaskEditor', () => ({ default: ({ initialMask, sourceUrl, selectionHint, onApply, onCancel }: {
  initialMask?: Blob; sourceUrl: string; selectionHint?: string; onApply: (png: Blob) => void; onCancel: () => void;
}) => <div role="dialog" aria-label="Paint test" data-original={sourceUrl}>
  {selectionHint && <span>{selectionHint}</span>}
  {initialMask && <span>Previous selection</span>}
  <button onClick={() => onApply(new Blob(['changed'], { type: 'image/png' }))}>Keep selection</button>
  <button onClick={onCancel}>Cancel painting</button>
</div> }));
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const editors = [{ id: 'bfl', displayName: 'FLUX', provider: 'bfl' }, { id: 'openai', displayName: 'OpenAI', provider: 'openai' }];
const source = { mediaId: 'first', url: '/preview.jpg' };
afterEach(() => { vi.restoreAllMocks(); downloadImage.mockReset(); });

describe('painted area actions', () => {
  it('explains how OpenAI uses the selection when reviewing a painted edit', () => {
    const area = { png: new Blob(['mask'], { type: 'image/png' }), model: 'openai' };
    const view = render(<PaintedAreaActions image={{ ...source, paintedArea: area }} editors={editors} onChange={vi.fn()} />);
    expect(screen.getByText('GPT Image may change unpainted areas.')).toBeVisible();
    view.rerender(<PaintedAreaActions image={{ ...source, paintedArea: { ...area, model: 'bfl' } }} editors={editors} onChange={vi.fn()} />);
    expect(screen.queryByText(/unpainted areas/i)).not.toBeInTheDocument();
  });

  it('loads the authenticated original only on demand, preserves cancel, and keeps the chosen editor with the mask', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    downloadImage.mockImplementation(async () => new Response(png, { headers: { 'Content-Type': 'image/png' } }));
    const onChange = vi.fn();
    const area = { png: new Blob(['old'], { type: 'image/png' }), model: 'bfl' };
    const props = { image: { ...source, paintedArea: area }, editors, onChange };
    const view = render(<PaintedAreaActions {...props} />);
    expect(downloadImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
    expect(await screen.findByRole('dialog')).toHaveAttribute('data-original', 'blob:original');
    expect(screen.getByText('Previous selection')).toBeVisible();
    expect(screen.queryByText(/unpainted areas/i)).not.toBeInTheDocument();
    expect(downloadImage).toHaveBeenCalledWith('first', expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel painting' }));
    expect(revoke).toHaveBeenCalledWith('blob:original');
    expect(onChange).not.toHaveBeenCalled();
    view.rerender(<PaintedAreaActions {...props} image={source} defaultEditor="openai" />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Select area' }));
    await screen.findByRole('dialog');
    expect(screen.getByText('GPT Image may change unpainted areas.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Keep selection' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('first', { model: 'openai', png: expect.any(Blob) });
    const paintedArea = onChange.mock.calls[0][1];
    view.rerender(<PaintedAreaActions {...props} image={{ ...source, paintedArea }} />);
    expect(screen.getByRole('combobox', { name: 'Image editor' })).toHaveValue('openai');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bfl' } });
    expect(onChange).toHaveBeenLastCalledWith('first', { model: 'bfl', png: paintedArea.png });
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(onChange).toHaveBeenLastCalledWith('first');
    expect(create).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('discards a late original when the draft or source changes', async () => {
    let finish!: (response: Response) => void;
    downloadImage.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stale');
    const onChange = vi.fn();
    const view = render(<PaintedAreaActions key="first" image={source} editors={editors} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select area' }));
    await waitFor(() => expect(downloadImage).toHaveBeenCalledOnce());
    view.rerender(<PaintedAreaActions key="second" image={{ ...source, mediaId: 'second' }} editors={editors} onChange={onChange} />);
    expect(downloadImage.mock.calls[0][1].aborted).toBe(true);
    await act(async () => { finish(new Response(png)); });
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('lets the user clear a selection when its editor stops being available while the original loads', async () => {
    const area = { png: new Blob(['mask'], { type: 'image/png' }), model: 'bfl' };
    const props = { image: { ...source, paintedArea: area }, editors, onChange: vi.fn() };
    downloadImage.mockReturnValue(new Promise(() => {}));
    const view = render(<PaintedAreaActions {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
    await waitFor(() => expect(downloadImage).toHaveBeenCalledOnce());
    view.rerender(<PaintedAreaActions {...props} editors={[]} />);
    const clear = screen.getByRole('button', { name: 'Clear selection' });
    expect(clear).toBeEnabled();
    fireEvent.click(clear);
    expect(props.onChange).toHaveBeenCalledWith('first');
    view.rerender(<PaintedAreaActions {...props} />);
    expect(downloadImage).toHaveBeenCalledTimes(1);
  });
});
