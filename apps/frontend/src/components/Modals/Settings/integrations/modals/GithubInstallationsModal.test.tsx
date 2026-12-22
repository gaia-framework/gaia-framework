import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ThemeContext, type Theme } from '../../../../../contexts/ThemeContext';
import GithubInstallationsModal from './GithubInstallationsModal';

it('keeps the portaled installations dialog in the current Settings theme', () => {
  const dialogIn = (theme: Theme) => (
    <ThemeContext.Provider value={{ theme, toggleTheme: vi.fn() }}>
      <GithubInstallationsModal
        show
        canLink
        installations={[]}
        connected={[]}
        linkingInstallationId={null}
        onClose={vi.fn()}
        onLink={vi.fn()}
      />
    </ThemeContext.Provider>
  );

  const { container, rerender } = render(dialogIn('dark'));
  const dialog = screen.getByRole('dialog', { name: 'GitHub App installations' });
  expect(container).not.toContainElement(dialog);
  expect(dialog).toHaveClass('settings-nested-modal', 'github-installations-modal', 'dark');

  rerender(dialogIn('light'));
  expect(dialog).toHaveClass('light');
  expect(dialog).not.toHaveClass('dark');
});
