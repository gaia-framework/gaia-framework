import React, { useLayoutEffect, useState } from 'react';
import { adminColors } from '../styles/adminTheme';

export type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'gaia.admin.theme';

const readTheme = (): Theme => {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
};

interface ThemeContextValue {
  theme: Theme;
  toggleTheme: (theme: Theme) => void;
}

export const ThemeContext = React.createContext<ThemeContextValue>({
  theme: 'dark',
  toggleTheme: () => {},
});

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.adminTheme = theme;
    root.dataset.bsTheme = theme;
    root.style.colorScheme = theme;
    for (const [name, value] of Object.entries(adminColors[theme])) {
      const cssName = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
      root.style.setProperty(`--admin-${cssName}`, value);
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Theme switching remains available when browser storage is disabled.
    }
  }, [theme]);

  const toggleTheme = (newTheme: Theme) => {
    setTheme(newTheme);
  };

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};
