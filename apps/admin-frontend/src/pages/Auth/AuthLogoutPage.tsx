import React, { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { ensureMsalInitialized, msalClient } from "../../lib/auth/msalClient";
import { useAuth } from "../../hooks/useAuth";

const AuthLogoutPage: React.FC = () => {
  const navigate = useNavigate();
  const { clearAuthState } = useAuth();

  useEffect(() => {
    const run = async () => {
      try {
        // Ensure local app state is cleared even if user lands here directly
        clearAuthState();

        // Also clear MSAL app cache to prevent “sticking” to a prior account in this SPA
        await ensureMsalInitialized();
        msalClient.setActiveAccount(null);
      } finally {
        navigate("/", { replace: true });
      }
    };

    void run();
  }, [clearAuthState, navigate]);

  return <div className="admin-route-loading" role="status">Loading GAIA Admin…</div>;
};

export default AuthLogoutPage;
