import AdminAuthBrand from '../../components/AdminAuthBrand';
import React from 'react';
import { CliOperationAuthorizationPage as SharedPage } from '@gaia-framework/auth-ui';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { AuthService } from '../../services/AuthService';
import { createAdminCredentialReauthenticationUrl } from '../../utils/credentialReauthentication';

const CliOperationAuthorizationPage: React.FC = () => {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const authService = React.useMemo(() => new AuthService(), []);
  return <div className="admin-cli-authorization"><AdminAuthBrand /><SharedPage
    authService={authService}
    accessToken={auth.accessToken || undefined}
    authenticated={Boolean(auth.loggedIn && (auth.role === 'admin' || auth.role === 'owner'))}
    authResolved={auth.authResolved}
    onSignIn={() => navigate(createAdminCredentialReauthenticationUrl(`${location.pathname}${location.search}`))}
    onSetUpPasskey={() => navigate('/security')}
  /></div>;
};

export default CliOperationAuthorizationPage;
