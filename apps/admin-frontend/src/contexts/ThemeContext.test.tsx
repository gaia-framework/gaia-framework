import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useContext } from 'react';
import { ThemeContext, ThemeProvider } from './ThemeContext';

function ThemeControl() {
  const { theme, toggleTheme } = useContext(ThemeContext);
  return <button onClick={() => toggleTheme(theme === 'dark' ? 'light' : 'dark')}>{theme}</button>;
}

describe('Admin theme preference', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('defaults to dark and applies the theme outside React for portaled dialogs', () => {
    render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    expect(screen.getByRole('button', { name: 'dark' })).toBeInTheDocument();
    expect(document.documentElement.dataset.adminTheme).toBe('dark');
    expect(document.documentElement.dataset.bsTheme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--admin-surface')).toBe('#282828');
  });

  it('restores the selected theme after remounting without changing the main app preference', () => {
    localStorage.setItem('theme', 'dark');
    const view = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'dark' }));
    expect(localStorage.getItem('gaia.admin.theme')).toBe('light');
    expect(localStorage.getItem('theme')).toBe('dark');
    view.unmount();
    render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    expect(screen.getByRole('button', { name: 'light' })).toBeInTheDocument();
    expect(document.documentElement.dataset.bsTheme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('supports switching themes when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'dark' }));
    expect(screen.getByRole('button', { name: 'light' })).toBeInTheDocument();
  });
});
