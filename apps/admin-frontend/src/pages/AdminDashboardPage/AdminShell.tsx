import React from 'react';
import AppProviders from '../../contexts/AppProviders';
import AdminDashboardPage from './AdminDashboardPage';

type AdminSection = 'users' | 'apiKeys' | 'allowedUsers' | 'security' | 'codeReview' | 'account' | 'systemStatus';

interface AdminShellProps {
  activeSection: AdminSection;
  onLogout: () => Promise<void>;
}

const AdminShell: React.FC<AdminShellProps> = ({ activeSection, onLogout }) => {
  return (
    <AppProviders>
      <AdminDashboardPage activeSection={activeSection} onLogout={onLogout} />
    </AppProviders>
  );
};

export default AdminShell;
