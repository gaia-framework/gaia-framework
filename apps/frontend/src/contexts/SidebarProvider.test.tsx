import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSidebar } from '../hooks/useSidebar';
import { SidebarProvider } from './SidebarProvider';

const SidebarState = () => {
  const {
    isDesktop,
    isSidebarOpen,
    closeSidebar,
    navigationToggleRef,
    openSidebar,
    toggleSidebar,
  } = useSidebar();

  return (
    <div>
      <output aria-label="Sidebar mode">{isDesktop ? 'desktop' : 'mobile'}</output>
      <output aria-label="Sidebar state">{isSidebarOpen ? 'open' : 'closed'}</output>
      <button onClick={openSidebar}>Open</button>
      <button onClick={closeSidebar}>Close</button>
      <button ref={navigationToggleRef} onClick={toggleSidebar}>Toggle</button>
      {isSidebarOpen ? <button onClick={toggleSidebar}>Close navigation</button> : null}
    </div>
  );
};

const setViewportMatch = (matches: boolean) => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches,
    media: '(min-width: 1024px)',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
};

describe('SidebarProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts docked on desktop and restores focus when its close control unmounts', async () => {
    setViewportMatch(true);
    render(<SidebarProvider><SidebarState /></SidebarProvider>);

    expect(screen.getByLabelText('Sidebar mode')).toHaveTextContent('desktop');
    expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('open');

    fireEvent.click(screen.getByRole('button', { name: 'Close navigation' }));
    expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('closed');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Toggle' })).toHaveFocus());
  });

  it('starts closed on mobile and supports explicit open and close actions', () => {
    setViewportMatch(false);
    render(<SidebarProvider><SidebarState /></SidebarProvider>);

    expect(screen.getByLabelText('Sidebar mode')).toHaveTextContent('mobile');
    expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('closed');

    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('open');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('closed');
  });
});
