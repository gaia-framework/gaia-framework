import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { editedRoot, readScene } from './layerDocument';
import { isolateLayer, paintedBounds } from './LayerOutline';
import LayerPicker from './LayerPicker';
import { useLayerHistory } from './useLayerHistory';

describe('layer editor history', () => {
  it('groups typing until blur and preserves a saved checkpoint through undo and redo', () => {
    const { result } = renderHook(useLayerHistory);
    const first = { 0: { text: 'Sea' } };
    const second = { 0: { text: 'Seal' } };

    act(() => result.current.commitEdit({ 0: { text: 'S' } }, '0text'));
    act(() => result.current.commitEdit(first, '0text'));
    act(() => result.current.endFieldEdit());
    act(() => result.current.commitEdit(second, '0text'));
    act(() => result.current.markSaved(second));
    expect(result.current.dirty).toBe(false);

    act(() => result.current.undo());
    expect(result.current.edits).toEqual(first);
    expect(result.current.dirty).toBe(true);
    act(() => result.current.undo());
    expect(result.current.edits).toEqual({});
    expect(result.current.canUndo).toBe(false);

    act(() => result.current.redo());
    act(() => result.current.redo());
    expect(result.current.edits).toEqual(second);
    expect(result.current.dirty).toBe(false);
  });

  it('discards obsolete redo entries and resets history on a different draft', () => {
    const { result } = renderHook(useLayerHistory);

    act(() => result.current.commitEdit({ 1: { x: 12 } }));
    act(() => result.current.undo());
    act(() => result.current.commitEdit({ 1: { y: 17 } }));
    expect(result.current.canRedo).toBe(false);

    act(() => result.current.restore({ 2: { x: 18 } }));
    expect(result.current).toMatchObject({ dirty: false, canUndo: false, canRedo: false });
  });
});

describe('layer selection', () => {
  it('measures visible pixels and ignores transparent padding and nearly transparent noise', () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    expect(paintedBounds(rgba, 4, 4)).toBeUndefined();

    rgba[3] = 2;
    rgba[(1 * 4 + 2) * 4 + 3] = 255;
    rgba[(3 * 4 + 3) * 4 + 3] = 255;
    expect(paintedBounds(rgba, 4, 4)).toEqual({ left: 0.5, top: 0.25, width: 0.5, height: 0.75 });
  });

  it('isolates a shared Nano Banana title through its visible instances without altering exports', () => {
    const scene = readScene('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60">'
      + '<defs><g id="title"><text>Bay</text></g><use id="alias" href="#title"/></defs>'
      + '<rect id="backdrop"/><g><use href="#alias"/></g><use href="#title"/></svg>');
    const text = scene.layers.find(layer => layer.text === 'Bay')!;
    const selection = isolateLayer(scene, {}, text.index);

    expect(selection.querySelector('rect')?.getAttribute('display')).toBe('none');
    expect(selection.querySelector('use[display], g[display]')).toBeNull();
    expect(scene.root.querySelector('[display]')).toBeNull();
  });

  it('offers only independent targets for linking in both layouts', () => {
    const scene = readScene('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30">'
      + '<text>Title</text><rect id="lamp"/><rect id="glow"/></svg>');
    const onChoose = vi.fn();
    const edits = { 1: { link: 1 }, 2: { link: 1 }, 0: { text: 'New title' } };
    const picker = render(<LayerPicker scene={scene} edits={edits} selected={scene.layers[1]} linking onChoose={onChoose} />);

    expect(picker.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(picker.getByRole('button', { name: 'New title' }));
    fireEvent.change(picker.getByRole('combobox', { name: 'Link with' }), { target: { value: '0' } });
    expect(onChoose.mock.calls).toEqual([[0], [0]]);
  });

  it('keeps alignment without stretching short replacements or widening a fitted title', () => {
    const scene = readScene('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60">'
      + '<text x="50" textLength="80" text-anchor="middle" lengthAdjust="spacingAndGlyphs">Port</text></svg>');
    const title = (text: string) => editedRoot(scene, { 0: { text } }).querySelector('text')!;

    expect(title('QA').getAttribute('textLength')).toBe('40');
    expect(title('QA').getAttribute('text-anchor')).toBe('middle');
    expect(title('🌅').getAttribute('textLength')).toBe('20');
    expect(title('').hasAttribute('textLength')).toBe(false);
    expect(title('Sunlight').getAttribute('textLength')).toBe('80');
    expect(scene.elements[0].getAttribute('textLength')).toBe('80');
  });
});
