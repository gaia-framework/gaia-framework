import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useTheme } from '../hooks/useTheme';
import { ThemeProvider } from './ThemeProvider';

const ThemeProbe = () => {
  const { theme } = useTheme();
  return <output aria-label="Active theme">{theme}</output>;
};

describe('ThemeProvider', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('starts a fresh browser in dark mode', () => {
    render(<ThemeProvider><ThemeProbe /></ThemeProvider>);
    expect(document.documentElement.dataset.gaiaTheme).toBe('dark');
  });

  it('hydrates the light theme from saved user settings', () => {
    localStorage.setItem('userSettings', JSON.stringify({ theme: 'light' }));

    render(<ThemeProvider><ThemeProbe /></ThemeProvider>);

    expect(screen.getByLabelText('Active theme')).toHaveTextContent('light');
  });

  it('falls back safely when saved settings are invalid', () => {
    localStorage.setItem('userSettings', '{not-json');

    render(<ThemeProvider><ThemeProbe /></ThemeProvider>);

    expect(screen.getByLabelText('Active theme')).toHaveTextContent('dark');
  });
});
