import React from 'react';
import { CliOperationAuthorizationPage as SharedPage } from '@gaia-framework/auth-ui';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks';
import { AuthService } from '../../services/AuthService';

const CliOperationAuthorizationPage: React.FC = () => {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const authService = React.useMemo(() => new AuthService(), []);
  const returnRoute = `${location.pathname}${location.search}`;
  const signInRoute = `/login?redirect=${encodeURIComponent(returnRoute)}&reauth=1`;
  return <SharedPage
    authService={authService}
    accessToken={auth.accessToken || undefined}
    authenticated={Boolean(auth.loggedIn)}
    authResolved={auth.authResolved}
    onSignIn={() => navigate(signInRoute)}
    onSetUpPasskey={() => navigate('/#settings/linked-accounts')}
  />;
};

export default CliOperationAuthorizationPage;
