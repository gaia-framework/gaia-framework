import React, { Suspense, lazy, useMemo } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AuthService, consumePostLoginRedirect } from "./services/AuthService";
import { ensureMsalInitialized, msalClient } from "./lib/auth/msalClient";
import { useAuth } from "./hooks/useAuth";
import logger from "./utils/logger";
import { config } from "./config/config";
import {
  ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY,
  normalizeAdminPostLoginRedirect,
} from './utils/credentialReauthentication';

const LoginPage = lazy(() => import('./pages/LoginPage/LoginPage'));
const AuthCallbackPage = lazy(() => import('./pages/Auth/AuthCallbackPage'));
const AuthLogoutPage = lazy(() => import('./pages/Auth/AuthLogoutPage'));
const RecoverAccountPage = lazy(() => import('./pages/RecoverAccountPage/RecoverAccountPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage/ResetPasswordPage'));
const AdminShell = lazy(() => import('./pages/AdminDashboardPage/AdminShell'));
const CliOperationAuthorizationPage = lazy(() => import('./pages/Auth/CliOperationAuthorizationPage'));
const CliAuthorizePage = lazy(() => import('./pages/Auth/CliAuthorizePage'));

type AdminSection = 'users' | 'apiKeys' | 'allowedUsers' | 'security' | 'codeReview' | 'account' | 'systemStatus';

const RouteFallback: React.FC = () => {
  return <div className="admin-route-loading" role="status">Loading GAIA Admin…</div>;
};

const ProtectedAdminRoute: React.FC<{ section: AdminSection; onLogout: () => Promise<void> }> = ({ section, onLogout }) => {
  const location = useLocation();
  const { isLoggedIn, authResolved, role } = useAuth();
  const canAccessAdmin = role === 'admin' || role === 'owner';

  if (!authResolved) {
    return <div className="admin-route-loading" role="status">Loading GAIA Admin…</div>;
  }

  if (!isLoggedIn || !canAccessAdmin) {
    const intendedPath = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/login?redirect=${encodeURIComponent(intendedPath)}`} replace />;
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <AdminShell activeSection={section} onLogout={onLogout} />
    </Suspense>
  );
};

const PublicLoginPage: React.FC = () => {
  const { isLoggedIn, authResolved, role } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const canAccessAdmin = isLoggedIn && (role === 'admin' || role === 'owner');

  React.useEffect(() => {
    if (!authResolved || !canAccessAdmin) {
      return;
    }

    const redirect = normalizeAdminPostLoginRedirect(
      consumePostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, location.search),
    );
    navigate(redirect ?? '/users', { replace: true });
  }, [authResolved, canAccessAdmin, location.search, navigate]);

  if (!authResolved || canAccessAdmin) {
    return <div className="admin-route-loading" role="status">Loading GAIA Admin…</div>;
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <LoginPage />
    </Suspense>
  );
};

const AppRouter: React.FC = () => {
  const navigate = useNavigate();
  const { authProvider, clearAuthState } = useAuth();
  const authService = useMemo(() => new AuthService(), []);

  const handleLogout = async () => {
    try {
      await authService.logout();

      clearAuthState();

      if (authProvider === 'msal' && config.gaiaAuthEntraSsoLogoutEnabled) {
        await ensureMsalInitialized();

        const account =
          msalClient.getActiveAccount() ??
          msalClient.getAllAccounts()[0];

        await msalClient.logoutRedirect({
          account,
          postLogoutRedirectUri: config.logoutRedirectUri,
        });

        await msalClient.clearCache().catch(() => logger.warn('Microsoft sign-out returned, but the local account cache could not be cleared.'));
        return;
      }

      navigate('/login', { replace: true });
    } catch {
      logger.error(`Logout cancelled`);
    }
  };

  return (
    <Routes>
      <Route path="/login" element={<PublicLoginPage />} />
      <Route path="/auth/callback" element={<Suspense fallback={<RouteFallback />}><AuthCallbackPage /></Suspense>} />
      <Route path="/auth/logout" element={<Suspense fallback={<RouteFallback />}><AuthLogoutPage /></Suspense>} />
      <Route path="/cli/authorize-operation" element={<Suspense fallback={<RouteFallback />}><CliOperationAuthorizationPage /></Suspense>} />
      <Route path="/cli/authorize" element={<Suspense fallback={<RouteFallback />}><CliAuthorizePage /></Suspense>} />
      <Route path="/reset-password" element={<Suspense fallback={<RouteFallback />}><ResetPasswordPage /></Suspense>} />
      <Route path="/recover-account" element={<Suspense fallback={<RouteFallback />}><RecoverAccountPage /></Suspense>} />
      <Route path="/" element={<Navigate to="/users" replace />} />
      <Route path="/system-status" element={<ProtectedAdminRoute section="systemStatus" onLogout={handleLogout} />} />
      <Route path="/users" element={<ProtectedAdminRoute section="users" onLogout={handleLogout} />} />
      <Route path="/api-keys" element={<ProtectedAdminRoute section="apiKeys" onLogout={handleLogout} />} />
      <Route path="/allowed-users" element={<ProtectedAdminRoute section="allowedUsers" onLogout={handleLogout} />} />
      <Route path="/security" element={<ProtectedAdminRoute section="security" onLogout={handleLogout} />} />
      <Route path="/account" element={<ProtectedAdminRoute section="account" onLogout={handleLogout} />} />
      <Route path="/code-review" element={<ProtectedAdminRoute section="codeReview" onLogout={handleLogout} />} />
      <Route path="*" element={<div>Not found</div>} />
    </Routes>
  );
};

export default AppRouter;
