import React, { useCallback, useEffect, useRef, useState } from 'react';
import logger from '../utils/logger';
import { SidebarContext } from './SidebarContext';

interface ProviderProps {
  children: React.ReactNode;
}

const DESKTOP_SIDEBAR_QUERY = '(min-width: 1024px)';

const getIsDesktop = () => (
  typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia(DESKTOP_SIDEBAR_QUERY).matches
);

export const SidebarProvider: React.FC<ProviderProps> = ({ children }) => {
  const [isDesktop, setIsDesktop] = useState(getIsDesktop);
  const [isSidebarOpen, setIsSidebarOpen] = useState(getIsDesktop);
  const navigationToggleRef = useRef<HTMLButtonElement>(null);

  const restoreNavigationToggleFocus = useCallback(() => {
    requestAnimationFrame(() => navigationToggleRef.current?.focus());
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(DESKTOP_SIDEBAR_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      setIsSidebarOpen(event.matches);
    };

    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  const openSidebar = useCallback(() => {
    setIsSidebarOpen(true);
  }, []);

  const closeSidebar = useCallback(() => {
    setIsSidebarOpen(false);
    restoreNavigationToggleFocus();
  }, [restoreNavigationToggleFocus]);

  const toggleSidebar = useCallback(() => {
    const newState = !isSidebarOpen;
    setIsSidebarOpen(newState);
    logger.log(`Sidebar state: ${newState}`);
    if (!newState) {
      restoreNavigationToggleFocus();
    }
  }, [isSidebarOpen, restoreNavigationToggleFocus]);

  return (
    <SidebarContext.Provider value={{
      isSidebarOpen,
      isDesktop,
      openSidebar,
      closeSidebar,
      toggleSidebar,
      navigationToggleRef,
    }}>
      {children}
    </SidebarContext.Provider>
  );
};