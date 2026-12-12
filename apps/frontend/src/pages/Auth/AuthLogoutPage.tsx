import AuthProgress from './AuthProgress';
import React, { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../hooks";
import { msalClient } from "../../lib/auth/msalClient";

const AuthLogoutPage: React.FC = () => {
  const navigate = useNavigate();
  const { setAccessToken, setLoggedIn, setUseCookies, setAuthProvider, clearAuthState } = useAuth();

  useEffect(() => {
    const run = async () => {
      try {
        // Ensure local app state is cleared even if user lands here directly
        clearAuthState();

        // Also clear MSAL app cache to prevent “sticking” to a prior account
        msalClient.setActiveAccount(null);
      } finally {
        navigate("/", { replace: true });
      }
    };

    void run();
  }, [
    navigate,
    setAccessToken,
    setLoggedIn,
    setUseCookies,
    setAuthProvider,
    clearAuthState
  ]);

  return <AuthProgress label="Signing out…" />;
};

export default AuthLogoutPage;