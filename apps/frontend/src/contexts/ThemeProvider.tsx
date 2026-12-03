import React, { useLayoutEffect, useState } from "react";
import { ThemeContext } from "./ThemeContext";
import type { Theme } from "./ThemeContext";

const getSavedTheme = (): Theme => {
  try {
    const savedSettings = localStorage.getItem('userSettings');
    if (!savedSettings) {
      return 'dark';
    }

    const parsedSettings = JSON.parse(savedSettings) as { theme?: unknown };
    return parsedSettings.theme === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
};

export const ThemeProvider: React.FC<{ children: React.ReactNode; }> = ({ children }) => {
  const [theme, setTheme] = useState<Theme>(getSavedTheme);

  // Dialogs from both UI libraries render in portals outside the app shell.
  useLayoutEffect(() => {
    document.documentElement.dataset.gaiaTheme = theme;
    return () => { delete document.documentElement.dataset.gaiaTheme; };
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