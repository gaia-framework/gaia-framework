import React from 'react';
import Header from '../../components/Header/Header';
import { Sidebar } from '../../components/Sidebar/Sidebar';
import { useTheme } from '../../hooks/useTheme';
import { useSidebar } from '../../hooks/useSidebar';
import { Outlet } from 'react-router-dom';
import { VoiceCallShell } from '../../components/Chat/Voice/VoiceCallShell';
import { RunCompanionShell } from '../../components/Chat/Companion/RunCompanionShell';
import SettingsController from '../../components/Modals/Settings/SettingsController';

interface HomePageProps {
}

const HomePage: React.FC<HomePageProps> = () => {
  const { theme } = useTheme();
  const { isSidebarOpen, isDesktop } = useSidebar();

  return (
    <div className={`App app-shell ${theme} ${isSidebarOpen ? 'sidebar-open' : 'sidebar-closed'} ${isDesktop ? 'sidebar-desktop' : 'sidebar-mobile'}`}>
      <Sidebar />
      <div className="app-shell__main">
        <Header />
        <VoiceCallShell>
          <RunCompanionShell>
            <div className="app-shell__content">
              <React.Suspense fallback={null}><Outlet /></React.Suspense>
            </div>
          </RunCompanionShell>
          <SettingsController />
        </VoiceCallShell>
      </div>
    </div>
  );
};

export default HomePage;
