import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import WorkflowCanvas from './WorkflowCanvas';
import { edgePath, portPoint, workflowBounds } from './workflowLayout';

describe('workflow canvas edits', () => {
  it('zooms only the canvas for a modified wheel gesture, clamps the scale and restores fit', () => {
    const graph: WorkflowDefinition = {
      schemaVersion: 1,
      entry: 'done',
      nodes: [{ id: 'done', kind: 'output' }],
      edges: [],
    };
    render(<WorkflowCanvas graph={graph} selected="" select={vi.fn()} move={vi.fn()} />);
    const canvas = screen.getByRole('region', { name: 'Workflow canvas' });
    const level = screen.getByLabelText('Zoom level');
    const output = screen.getByRole('button', { name: /Output/ });
    const plain = fireEvent.wheel(canvas, { deltaY: -120, cancelable: true });
    expect(plain).toBe(true);
    expect(level).toHaveTextContent('100%');

    const modified = fireEvent.wheel(canvas, { deltaY: -120, ctrlKey: true, cancelable: true });
    expect(modified).toBe(false);
    expect(level).toHaveTextContent('130%');
    fireEvent.keyDown(output, { key: '0' });
    expect(level).toHaveTextContent('100%');
    fireEvent.keyDown(output, { key: '=' });
    expect(level).toHaveTextContent('125%');
    fireEvent.keyDown(output, { key: '1' });
    expect(level).toHaveTextContent('100%');
    for (let i = 0; i < 8; i++) fireEvent.wheel(canvas, { deltaY: -320, metaKey: true });
    expect(level).toHaveTextContent('300%');
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeDisabled();
    fireEvent.wheel(canvas, { deltaY: 3, deltaMode: 1, ctrlKey: true });
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Read at 100% zoom' }));
    expect(level).toHaveTextContent('100%');
    fireEvent.wheel(canvas, { deltaY: -240, ctrlKey: true });
    fireEvent.doubleClick(screen.getByRole('button', { name: /Output/ }));
    expect(level).toHaveTextContent('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Fit graph to canvas' }));
    expect(level).toHaveTextContent('100%');
  });

  it('keeps the mounted graph intact while the viewport changes scale', () => {
    const readLabel = vi.fn(() => 'Return output');
    const graph: WorkflowDefinition = {
      schemaVersion: 1,
      entry: 'done',
      nodes: [{ id: 'done', kind: 'output', get label() { return readLabel(); } }],
      edges: [],
    };
    render(<WorkflowCanvas graph={graph} selected="done" select={vi.fn()} move={vi.fn()} />);
    const canvas = screen.getByRole('region', { name: 'Workflow canvas' });
    const node = screen.getByRole('button', { name: /Return output/ });
    readLabel.mockClear();

    fireEvent.wheel(canvas, { deltaY: -120, ctrlKey: true });
    fireEvent.keyDown(node, { key: '0' });
    fireEvent.click(screen.getByRole('button', { name: 'Fit graph to canvas' }));

    expect(screen.getByRole('button', { name: /Return output/ })).toBe(node);
    expect(readLabel).not.toHaveBeenCalled();
  });

  it('pans from a card with the secondary button without selecting or moving it', () => {
    const graph: WorkflowDefinition = {
      schemaVersion: 1,
      entry: 'done',
      nodes: [{ id: 'done', kind: 'output' }],
      edges: [],
    };
    const select = vi.fn();
    const move = vi.fn();
    render(<WorkflowCanvas graph={graph} selected="" select={select} move={move} />);
    const canvas = screen.getByRole('region', { name: 'Workflow canvas' });
    const node = screen.getByRole('button', { name: /Output/ });
    canvas.setPointerCapture = vi.fn();
    canvas.hasPointerCapture = vi.fn(() => true);
    canvas.releasePointerCapture = vi.fn();
    canvas.scrollLeft = 300;
    canvas.scrollTop = 150;
    const down = { pointerId: 7, button: 2, buttons: 2, clientX: 80, clientY: 64 };
    fireEvent.pointerDown(node, down);
    fireEvent.pointerMove(canvas, { ...down, clientX: 112, clientY: 43 });
    expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([268, 171]);
    fireEvent.pointerCancel(canvas, down);
    fireEvent.pointerMove(canvas, { ...down, clientX: 200, clientY: 100 });
    expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([268, 171]);
    expect(select).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });

  it('fits a layout to its cards at any world coordinates', () => {
    const near = workflowBounds([{x: 10, y: 40}, {x: 350, y: 65}]);
    const far = workflowBounds([{x: -9990, y: 10040}, {x: -9650, y: 10065}]);
    expect(far).toEqual({ ...near, minX: near.minX - 10000, minY: near.minY + 10000 });
  });

  it('routes around an intervening card using the exact port centers', () => {
    const origin = { x: -5, y: -8 };
    const start = { x: 36, y: 38 },
      end = { x: 548, y: 38 };
    const wire = edgePath(start, end, origin, 9, [{ id: 'middle', x: 292, y: 38 }], 'first', 'last');
    const source = portPoint(start, origin, 'out', 9),
      target = portPoint(end, origin, 'in');
    expect(wire.d.startsWith('M ' + source.x + ' ' + source.y + ' h')).toBe(true);
    expect(wire.d.endsWith('V ' + target.y + ' H ' + target.x)).toBe(true);
    const lane = Number(wire.d.match(/ V ([-\d.]+)/)?.[1]);
    expect(lane < 38 - origin.y || lane > 108 - origin.y).toBe(true);
  });

  it('preserves signed coordinates from a mobile layout during keyboard and pointer moves', () => {
    const graph: WorkflowDefinition = {
      schemaVersion: 1,
      entry: 'node',
      nodes: [{ id: 'node', kind: 'output', label: 'Signed' }],
      edges: [],
      layout: { node: { x: -200, y: -50 } },
    };
    const move = vi.fn();
    render(<WorkflowCanvas graph={graph} selected="node" select={vi.fn()} move={move} />);
    const node = screen.getByRole('button', { name: /Signed/ });
    fireEvent.keyDown(node, { key: 'ArrowRight', altKey: true });
    expect(move).toHaveBeenLastCalledWith('node', { x: -184, y: -50 });
    node.setPointerCapture = vi.fn();
    const start = { pointerId: 3, button: 0, buttons: 1, isPrimary: true, clientX: 60, clientY: 40 };
    fireEvent.pointerDown(node.querySelector('[data-drag-handle]')!, start);
    fireEvent.pointerMove(node, { ...start, clientX: 45 });
    fireEvent.pointerUp(node, { ...start, clientX: 42 });
    expect(move).toHaveBeenLastCalledWith('node', { x: -218, y: -50 });
  });

  it('separates selection, cancelled drags and intentional moves', () => {
    const graph: WorkflowDefinition = {
      schemaVersion: 1,
      entry: 'first',
      nodes: [{ id: 'first', kind: 'output', label: 'Finish' }],
      layout: { first: { x: 30, y: 40 } },
      edges: [],
    };
    const select = vi.fn(),
      move = vi.fn();
    render(<WorkflowCanvas graph={graph} selected="first" select={select} move={move} />);
    const node = screen.getByRole('button', { name: /Finish/ });
    const grip = node.querySelector('[data-drag-handle]')!;
    node.setPointerCapture = vi.fn();
    const start = { pointerId: 2, isPrimary: true, button: 0, buttons: 1, clientX: 100, clientY: 100 };
    const translated = { ...start, clientX: 133, clientY: 125 };
    fireEvent.click(node);
    expect(select).toHaveBeenCalledWith('first');
    fireEvent.pointerDown(node, start);
    fireEvent.pointerMove(node, translated);
    fireEvent.pointerUp(node, translated);
    expect(move).not.toHaveBeenCalled();
    fireEvent.pointerDown(grip, start);
    fireEvent.pointerMove(node, translated);
    fireEvent.pointerCancel(node, start);
    expect(move).not.toHaveBeenCalled();
    fireEvent.pointerDown(grip, start);
    fireEvent.pointerMove(node, translated);
    expect(move).not.toHaveBeenCalled();
    fireEvent.pointerUp(node, translated);
    expect(move).toHaveBeenCalledWith('first', { x: 63, y: 65 });
    move.mockClear();
    fireEvent.pointerDown(grip, start);
    fireEvent.pointerMove(node, translated);
    fireEvent.pointerUp(node, start);
    expect(move).not.toHaveBeenCalled();

    fireEvent.pointerDown(grip, start);
    fireEvent.pointerCancel(node, { ...start, pointerId: 8 });
    fireEvent.pointerUp(node, translated);
    expect(move).toHaveBeenCalledWith('first', { x: 63, y: 65 });
    fireEvent.keyDown(node, { altKey: true, key: 'ArrowRight' });
    expect(move).toHaveBeenCalledWith('first', { x: 46, y: 40 });
  });
});
