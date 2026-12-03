import React from 'react';

export type Theme = 'light' | 'dark';

interface ThemeContextValue {
  theme: Theme;
  toggleTheme: (theme: Theme) => void;
}

export const ThemeContext = React.createContext<ThemeContextValue | undefined>(undefined);