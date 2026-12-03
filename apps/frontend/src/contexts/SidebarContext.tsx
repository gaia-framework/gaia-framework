import { createContext } from 'react';
import type { RefObject } from 'react';

interface SidebarContextValue {
  isSidebarOpen: boolean;
  isDesktop: boolean;
  openSidebar: () => void;
  closeSidebar: () => void;
  toggleSidebar: () => void;
  navigationToggleRef: RefObject<HTMLButtonElement | null>;
}

export const SidebarContext = createContext<SidebarContextValue | undefined>(undefined);
