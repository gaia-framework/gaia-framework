import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { CodeSummary } from '@gaia-framework/code-preview-client';
import { panelSelection } from './panelSelection';
import { useCodePanelSize, CodePanelResize } from './CodePanelSize';

function TestPanel() {
  return <CodePanelResize {...useCodePanelSize()} />;
}

test('keyboard resize is bounded, restores after remount and can reset', async () => {
  localStorage.setItem('gaia.code.panel.width', 'invalid');
  const panel = render(<TestPanel />);
  const handle = screen.getByRole('separator', { name: 'Panel width' });
  expect(handle).toHaveAttribute('aria-valuenow', '800');
  fireEvent.keyDown(handle, { key: 'Home' });
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(handle).toHaveAttribute('aria-valuenow', '560');
  fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
  await waitFor(() => expect(localStorage.getItem('gaia.code.panel.width')).toBe('640'));
  panel.unmount();
  const next = render(<TestPanel />);
  const restored = screen.getByRole('separator');
  expect(restored).toHaveAttribute('aria-valuenow', '640');
  fireEvent.doubleClick(restored);
  expect(restored).toHaveAttribute('aria-valuenow', '800');
  next.unmount();
  localStorage.removeItem('gaia.code.panel.width');
});

test('only restore a task still in the same authorized conversation and account', () => {
  const task = { id: 'id', origin: 'chat' } as CodeSummary;
  const choice = panelSelection('user', 'chat');
  choice.remember(task.id);
  expect(choice.restore([])).toBeUndefined();
  expect(choice.restore([{ ...task, origin: 'other' }])).toBeUndefined();
  expect(panelSelection('another', 'chat').restore([task])).toBeUndefined();
  expect(panelSelection('user', 'other').restore([{ ...task, origin: 'other' }])).toBeUndefined();
  expect(choice.restore([task])).toEqual(task);
  choice.remember();
  expect(choice.restore([task])).toBeUndefined();
});
