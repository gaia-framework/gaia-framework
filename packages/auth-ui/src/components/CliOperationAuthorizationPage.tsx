import React from 'react';
import { Alert, Box, Button, CircularProgress, Paper, Typography } from '@mui/material';
import { ApiClientError, type AdminAssuranceAction } from '@gaia-framework/browser-sdk';
import { completePasskeyStepUpFlow } from '@gaia-framework/browser-sdk';

interface OperationAuthService {
  getCliOperationAuthorization(requestId: string, accessToken?: string): Promise<{ action: AdminAssuranceAction; expiresAt: string }>;
  completeCliOperationAuthorization(requestId: string, passkeyVerificationToken?: string, accessToken?: string): Promise<{ redirectTo: string }>;
  startPasskeyStepUp: Parameters<typeof completePasskeyStepUpFlow>[0]['startPasskeyStepUp'];
  completePasskeyStepUp: Parameters<typeof completePasskeyStepUpFlow>[0]['completePasskeyStepUp'];
}

export interface CliOperationAuthorizationPageProps {
  authService: OperationAuthService;
  accessToken?: string;
  authenticated: boolean;
  authResolved: boolean;
  onSignIn: () => void;
  onSetUpPasskey: () => void;
}

export const CliOperationAuthorizationPage: React.FC<CliOperationAuthorizationPageProps> = ({
  authService,
  accessToken,
  authenticated,
  authResolved,
  onSignIn,
  onSetUpPasskey,
}) => {
  const requestId = new URLSearchParams(window.location.search).get('request') ?? '';
  const [authorization, setAuthorization] = React.useState<{ action: AdminAssuranceAction; expiresAt: string }>();
  const [error, setError] = React.useState<string>();
  const [requiresPasskeyEnrollment, setRequiresPasskeyEnrollment] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!authResolved || !authenticated || !requestId) return;
    authService.getCliOperationAuthorization(requestId, accessToken)
      .then(setAuthorization)
      .catch(() => setError('This authorization request is invalid or has expired.'));
  }, [accessToken, authResolved, authService, authenticated, requestId]);

  const authorize = async () => {
    if (!authorization) return;
    setBusy(true);
    setError(undefined);
    setRequiresPasskeyEnrollment(false);
    try {
      let result: { redirectTo: string };
      try {
        result = await authService.completeCliOperationAuthorization(requestId, undefined, accessToken);
      } catch (cause) {
        if (!(cause instanceof ApiClientError) || cause.code !== 'assurance_required') throw cause;
        const details = cause.details as { reason?: string; requiredLevel?: string } | undefined;
        if (details?.reason === 'auth_too_old' && details.requiredLevel === 'elevated') {
          onSignIn();
          return;
        }
        const proof = await completePasskeyStepUpFlow(authService, authorization.action, { accessToken });
        result = await authService.completeCliOperationAuthorization(requestId, proof.verificationToken, accessToken);
      }
      window.location.assign(result.redirectTo);
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'passkey_not_enrolled') {
        setRequiresPasskeyEnrollment(true);
        setError('This operation requires a passkey, but none is enrolled for this account. Set up a passkey, then run the Admin CLI command again.');
        return;
      }
      setError('GAIA could not authorize this operation. Verify your account and try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!authResolved) return <Box sx={{ minHeight: '100vh', bgcolor: '#181818' }} />;

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: '#181818', display: 'grid', placeItems: 'center', p: 2 }}>
      <Paper
        data-testid="cli-authorization-panel"
        elevation={0}
        sx={{
          width: '100%',
          maxWidth: 520,
          p: { xs: 2.5, sm: 3.5 },
          bgcolor: '#242424',
          color: '#f5f5f5',
          border: '1px solid #3a3a3a',
          borderRadius: 1,
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
          colorScheme: 'dark',
          '& .MuiAlert-root': {
            bgcolor: '#321f1f',
            color: '#ffd7d7',
            border: '1px solid #6d3535',
          },
        }}
      >
        <Typography
          variant="overline"
          sx={{ color: '#90caf9', display: 'block', fontWeight: 700, mb: 0.5 }}
        >
          Secure operator authorization
        </Typography>
        <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>Authorize GAIA Admin CLI</Typography>
        {!requestId && <Alert severity="error">The authorization request is missing.</Alert>}
        {!authenticated && (
          <>
            <Typography sx={{ color: '#b8b8b8', mb: 2.5 }}>
              Sign in with an administrator account to continue.
            </Typography>
            <Button
              variant="contained"
              onClick={onSignIn}
              sx={{ bgcolor: '#90caf9', color: '#101820', '&:hover': { bgcolor: '#64b5f6' } }}
            >
              Sign In
            </Button>
          </>
        )}
        {authenticated && authorization && (
          <>
            <Typography sx={{ color: '#b8b8b8', mb: 2.5 }}>
              Approve the requested administrator action: <strong>{authorization.action}</strong>.
            </Typography>
            {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
            {requiresPasskeyEnrollment ? (
              <Button
                variant="contained"
                onClick={onSetUpPasskey}
                sx={{ bgcolor: '#90caf9', color: '#101820', '&:hover': { bgcolor: '#64b5f6' } }}
              >
                Set Up Passkey
              </Button>
            ) : (
              <Button
                variant="contained"
                disabled={busy}
                onClick={authorize}
                startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
                sx={{ bgcolor: '#90caf9', color: '#101820', '&:hover': { bgcolor: '#64b5f6' } }}
              >
                Authorize
              </Button>
            )}
          </>
        )}
        {error && !authorization && <Alert severity="error">{error}</Alert>}
      </Paper>
    </Box>
  );
};
