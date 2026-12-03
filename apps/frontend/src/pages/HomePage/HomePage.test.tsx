import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import HomePage from './HomePage';
import { AudioProvider } from '../../contexts/AudioProvider';
import { useAudio } from '../../hooks/audio/useAudio';

vi.mock('../../components/Header/Header', () => ({ default: () => <header>Header</header> }));
vi.mock('../../components/Sidebar/Sidebar', () => ({ Sidebar: () => <nav>Sidebar</nav> }));
vi.mock('../../components/Modals/Settings/SettingsController', () => ({ default: () => null }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../hooks/useSidebar', () => ({
  useSidebar: () => ({ isSidebarOpen: true, isDesktop: true }),
}));

function StartPlayback() {
  const { handleAudioPlay } = useAudio();
  return <button onClick={handleAudioPlay}>Play message</button>;
}

describe('Chat layout during playback', () => {
  it('never adds a floating volume slider when message audio starts', () => {
    render(<MemoryRouter><AudioProvider><HomePage /><StartPlayback /></AudioProvider></MemoryRouter>);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play message' }));
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeVisible();
    expect(screen.getByRole('banner').closest('.App')).toHaveClass('sidebar-open', 'sidebar-desktop');
  });
});
