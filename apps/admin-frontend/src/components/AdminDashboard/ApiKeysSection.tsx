import { AdminPageHeader, AdminCellValue, AdminEmptyState } from './AdminPresentation';
import React, { useState } from 'react';
import {
  Alert, Box, Typography, Paper, TextField, Button, Dialog, DialogTitle,
  DialogContent, DialogActions, InputAdornment,
} from '@mui/material';
import { DataGrid, type GridColDef } from '@mui/x-data-grid';
import { toast } from 'react-toastify';
import FingerprintIcon from '@mui/icons-material/Fingerprint';
import KeyOutlinedIcon from '@mui/icons-material/KeyOutlined';
import SearchIcon from '@mui/icons-material/Search';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import type { AssuranceChallengeDetails, PasskeyStepUpAction } from '@gaia-framework/browser-sdk';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { ApiClientError, completePasskeyStepUpFlow } from '../../services/AuthService';
import { isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';
import type { ApiKey, User } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';
import Autocomplete, { createFilterOptions } from '@mui/material/Autocomplete';
import AdminConfirmationDialog from './AdminConfirmationDialog';
import BotServiceVerificationNotice from './BotServiceVerificationNotice';
import {
  ADMIN_CREDENTIAL_RETURN_ROUTE,
  ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY,
  createAdminCredentialReauthenticationUrl,
} from '../../utils/credentialReauthentication';

interface Props {
  apiKeys: ApiKey[];
  apiKeySearch: string;
  onSearchChange: (val: string) => void;
  onDataChanged: () => void;
  onOpenSecurity: () => void;
  users: User[];
}

type PrivilegedAction =
  | { kind: 'create_api_key'; name: string; userId?: string }
  | { kind: 'create_bot_service'; name: string }
  | { kind: 'rotate_bot_service_key'; serviceUserId: string; keyId: string }
  | { kind: 'revoke_api_key'; keyId: string }
  | { kind: 'remove_bot_service'; serviceUserId: string };

const getStepUpAction = (action: PrivilegedAction): PasskeyStepUpAction =>
  action.kind === 'remove_bot_service' ? 'admin_user_deletion' : 'admin_credential_management';

const isMatchingStepUpAction = (
  action: PrivilegedAction,
  challengeAction: string,
): challengeAction is PasskeyStepUpAction => challengeAction === getStepUpAction(action);

const getActionFailureMessage = (action: PrivilegedAction): string => {
  switch (action.kind) {
    case 'create_api_key': return 'Failed to create API key';
    case 'create_bot_service': return 'Failed to create bot service';
    case 'rotate_bot_service_key': return 'Failed to rotate bot service key';
    case 'revoke_api_key': return 'Failed to revoke API key';
    case 'remove_bot_service': return 'Failed to remove bot service';
  }
};

const isMissingPasskeyError = (error: unknown): boolean =>
  error instanceof Error
  && error.message.toLowerCase().includes('no enrolled passkeys');

const isAssuranceChallengeDetails = (value: unknown): value is AssuranceChallengeDetails => {
  if (!value || typeof value !== 'object') return false;

  const details = value as Partial<AssuranceChallengeDetails>;
  return typeof details.action === 'string'
    && (details.requiredLevel === 'elevated' || details.requiredLevel === 'phishing_resistant')
    && typeof details.currentLevel === 'string'
    && typeof details.reason === 'string'
    && typeof details.maxAgeMinutes === 'number';
};

const getAssuranceGuidance = (
  challenge: AssuranceChallengeDetails | null,
  hasEnrolledPasskey: boolean | null,
  passkeysSupported: boolean,
): string => {
  if (challenge?.requiredLevel === 'elevated') {
    if (challenge.reason !== 'auth_too_old') return 'Sign in again or verify with an enrolled passkey to confirm this credential operation.';
    return `Your interactive sign-in is older than ${challenge.maxAgeMinutes} minutes. Sign in again, then confirm the credential operation.`;
  }
  if (!passkeysSupported) {
    return 'This browser cannot perform passkey verification. Use a supported browser or ask the operator to select the elevated policy.';
  }
  if (hasEnrolledPasskey === false) {
    return 'No passkey is enrolled for this administrator. Add one in Security, then return here to create or change credentials.';
  }
  return 'Creating or changing credentials requires phishing-resistant verification. Confirm this action with your passkey.';
};

const VerificationActionButton: React.FC<{
  challenge: AssuranceChallengeDetails | null;
  hasEnrolledPasskey: boolean | null;
  passkeysSupported: boolean;
  verifyingPasskey: boolean;
  onSignInAgain: () => void;
  onOpenSecurity: () => void;
  onVerifyWithPasskey: () => void;
}> = ({
  challenge,
  hasEnrolledPasskey,
  passkeysSupported,
  verifyingPasskey,
  onSignInAgain,
  onOpenSecurity,
  onVerifyWithPasskey,
}) => {
  if (challenge?.requiredLevel === 'elevated') {
    return <Button variant="contained" onClick={onSignInAgain} sx={{ textTransform: 'none' }}>Sign In Again</Button>;
  }
  if (hasEnrolledPasskey === false) {
    return (
      <Button variant="contained" startIcon={<FingerprintIcon />} onClick={onOpenSecurity} sx={{ textTransform: 'none' }}>
        Set Up Passkey
      </Button>
    );
  }
  if (!passkeysSupported) return null;
  return (
    <Button
      variant="contained"
      startIcon={<FingerprintIcon />}
      disabled={verifyingPasskey}
      onClick={onVerifyWithPasskey}
      sx={{ textTransform: 'none' }}
    >
      {verifyingPasskey ? 'Verifying...' : 'Verify with Passkey'}
    </Button>
  );
};

const ApiKeysSection: React.FC<Props> = ({
  apiKeys,
  apiKeySearch,
  onSearchChange,
  onDataChanged,
  onOpenSecurity,
  users,
}) => {
  const { accessToken, clearAuthState } = useAuth();
  const { apiKeyService, adminUserService, authService, userService } = useServices();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [keyName, setKeyName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdKeyValue, setCreatedKeyValue] = useState<string | null>(null);
  const [botServiceOpen, setBotServiceOpen] = useState(false);
  const [botServiceName, setBotServiceName] = useState('');
  const [removeServiceUserId, setRemoveServiceUserId] = useState<string | null>(null);
  const [pendingPrivilegedAction, setPendingPrivilegedAction] = useState<PrivilegedAction | null>(null);
  const [verifyingPasskey, setVerifyingPasskey] = useState(false);
  const [assuranceChallenge, setAssuranceChallenge] = useState<AssuranceChallengeDetails | null>(null);
  const [hasEnrolledPasskey, setHasEnrolledPasskey] = useState<boolean | null>(null);
  const [credentialConfirmation, setCredentialConfirmation] = useState<Extract<PrivilegedAction, { kind: 'rotate_bot_service_key' | 'revoke_api_key' }> | null>(null);
  const passkeysSupported = isPasskeySupported();
  const genericKeyOwners = users.filter(user => user.servicePurpose !== 'bot');

  const columns: GridColDef[] = [
    { field: 'id', headerName: 'ID', flex: 1.4, minWidth: 160, renderCell: params => <AdminCellValue value={params.value} mono hasFocus={params.hasFocus} /> },
    { field: 'name', headerName: 'Name', flex: 1, minWidth: 145, renderCell: params => <AdminCellValue value={params.value} hasFocus={params.hasFocus} /> },
    { field: 'userId', headerName: 'User ID', flex: 1.2, minWidth: 160, renderCell: params => <AdminCellValue value={params.value} mono hasFocus={params.hasFocus} /> },
    {
      field: 'createdAt',
      headerName: 'Created At',
      flex: 1,
      minWidth: 160,
      valueGetter: (_, row) => new Date(row.createdAt).toLocaleString(),
    },
    {
      field: 'lastUsedAt',
      headerName: 'Last Used',
      flex: 1,
      minWidth: 160,
      valueGetter: (_, row) => row.lastUsedAt ? new Date(row.lastUsedAt).toLocaleString() : '—',
    },
    {
      field: 'revokedAt',
      headerName: 'Revoked',
      flex: 1,
      minWidth: 145,
      valueGetter: (_, row) => row.revokedAt ? new Date(row.revokedAt).toLocaleString() : '—',
    },
    {
      field: 'servicePurpose',
      headerName: 'Purpose',
      flex: 0.8,
      minWidth: 80,
      valueGetter: (_, row) => users.find(user => user.id === row.userId)?.servicePurpose ?? '-',
    },
    { field: 'authorizationMode', headerName: 'Authority', flex: 0.8, minWidth: 90 },
    {
      field: 'capabilities',
      headerName: 'Capabilities',
      flex: 1.5,
      minWidth: 160,
      renderCell: params => <AdminCellValue value={params.value} hasFocus={params.hasFocus} />,
      valueGetter: (_, row) => row.capabilities?.join(', ') || '—',
    },
    {
      field: 'actions',
      headerName: 'Actions',
      width: 300,
      minWidth: 300,
      sortable: false,
      filterable: false,
      renderCell: (params) => (
        <Box sx={{ display: 'flex', gap: 1 }}>
          {params.row.authorizationMode === 'scoped' && !params.row.revokedAt && (
            <Button size="small" disabled={creating} tabIndex={params.hasFocus ? 0 : -1} onClick={() => handleRotate(params.row.userId, params.row.id)}>Rotate</Button>
          )}
          <Button color="error" size="small" tabIndex={params.hasFocus ? 0 : -1} disabled={creating || Boolean(params.row.revokedAt)} onClick={() => handleRevoke(params.row.id)}>
            Revoke
          </Button>
          {params.row.authorizationMode === 'scoped' && (
            <Button color="error" size="small" disabled={creating} tabIndex={params.hasFocus ? 0 : -1} onClick={() => setRemoveServiceUserId(params.row.userId)}>
              Remove Service
            </Button>
          )}
        </Box>
      ),
    },
  ];

  const filtered = apiKeys.filter(
    (key) =>
      key.id.toLowerCase().includes(apiKeySearch.toLowerCase()) ||
      key.name?.toLowerCase().includes(apiKeySearch.toLowerCase()) ||
      key.userId.toLowerCase().includes(apiKeySearch.toLowerCase())
  );

  const executePrivilegedAction = async (
    action: PrivilegedAction,
    passkeyVerificationToken?: string,
  ): Promise<void> => {
    switch (action.kind) {
      case 'create_api_key': {
        const result = await apiKeyService.createApiKey(
          action.userId ? { name: action.name, userId: action.userId } : { name: action.name },
          passkeyVerificationToken,
        );
        setCreatedKeyValue(result.apiKey);
        setCreateOpen(false);
        setKeyName('');
        setSelectedUserId('');
        toast.success('API key created');
        break;
      }
      case 'create_bot_service': {
        const result = await apiKeyService.createBotService(action.name, passkeyVerificationToken);
        setCreatedKeyValue(result.apiKey.secret);
        setBotServiceOpen(false);
        setBotServiceName('');
        toast.success('Bot service created');
        break;
      }
      case 'rotate_bot_service_key': {
        const result = await apiKeyService.rotateBotServiceKey(
          action.serviceUserId,
          action.keyId,
          passkeyVerificationToken,
        );
        setCreatedKeyValue(result.apiKey.secret);
        toast.success('Bot service key rotated');
        break;
      }
      case 'revoke_api_key':
        await apiKeyService.revokeApiKey(action.keyId, passkeyVerificationToken);
        toast.success('API key revoked');
        break;
      case 'remove_bot_service':
        await adminUserService.deleteUser(action.serviceUserId, passkeyVerificationToken);
        setRemoveServiceUserId(null);
        toast.success('Bot service removed');
        break;
    }

    onDataChanged();
  };

  const runPrivilegedAction = async (action: PrivilegedAction): Promise<void> => {
    try {
      setCreating(true);
      await executePrivilegedAction(action);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'assurance_required') {
        const challenge = error.details;
        if (!isAssuranceChallengeDetails(challenge) || !isMatchingStepUpAction(action, challenge.action)) {
          toast.error('The server returned an invalid verification challenge. Refresh and try again.');
          return;
        }

        setAssuranceChallenge(challenge);
        setPendingPrivilegedAction(action);
        setHasEnrolledPasskey(null);
        try {
          const currentUser = await userService.getMe(accessToken || undefined);
          setHasEnrolledPasskey(
            (currentUser?.authenticators ?? []).some((authenticator) => authenticator.type === 'webauthn'),
          );
        } catch {
          // The passkey flow remains available if account metadata cannot be refreshed.
        }
        return;
      }

      toast.error(error instanceof Error ? error.message : getActionFailureMessage(action));
    } finally {
      setCreating(false);
    }
  };

  const handleCreateKey = () => {
    const name = keyName.trim();
    if (!name) return;
    void runPrivilegedAction({ kind: 'create_api_key', name, ...(selectedUserId ? { userId: selectedUserId } : {}) });
  };

  const handleCreateBotService = () => {
    const name = botServiceName.trim();
    if (!name) return;
    void runPrivilegedAction({ kind: 'create_bot_service', name });
  };

  const handleRotate = (serviceUserId: string, keyId: string) => {
    setCredentialConfirmation({ kind: 'rotate_bot_service_key', serviceUserId, keyId });
  };

  const handleRevoke = (keyId: string) => {
    setCredentialConfirmation({ kind: 'revoke_api_key', keyId });
  };

  const handleRemoveBotService = () => {
    if (!removeServiceUserId) return;
    void runPrivilegedAction({ kind: 'remove_bot_service', serviceUserId: removeServiceUserId });
  };

  const handleVerifyWithPasskey = async () => {
    const action = pendingPrivilegedAction;
    if (!action) return;

    try {
      setVerifyingPasskey(true);
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys. Sign in with a passkey on a supported browser to continue.');
      }

      const challengeAction = assuranceChallenge?.action ?? getStepUpAction(action);
      // The legacy action remains private to this rolling-version adapter. The
      // backend still binds the challenge and proof to the exact action value.
      const completion = await completePasskeyStepUpFlow(authService, challengeAction as PasskeyStepUpAction, {
        accessToken: accessToken || undefined,
        verifyWithPasskeyImpl: verifyWithPasskey,
      });
      await executePrivilegedAction(action, completion.verificationToken);
      setPendingPrivilegedAction(null);
      setAssuranceChallenge(null);
    } catch (error) {
      if (isMissingPasskeyError(error)) {
        setHasEnrolledPasskey(false);
      } else {
        toast.error(error instanceof Error ? error.message : getActionFailureMessage(action));
      }
    } finally {
      setVerifyingPasskey(false);
    }
  };

  const handleOpenSecurity = () => {
    setPendingPrivilegedAction(null);
    setAssuranceChallenge(null);
    onOpenSecurity();
  };

  const handleSignInAgain = async () => {
    setPendingPrivilegedAction(null);
    setAssuranceChallenge(null);
    setCreateOpen(false);
    setBotServiceOpen(false);
    setRemoveServiceUserId(null);
    setKeyName('');
    setSelectedUserId('');
    setBotServiceName('');
    sessionStorage.setItem(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, ADMIN_CREDENTIAL_RETURN_ROUTE);

    try {
      await authService.logout();
    } catch {
      // Local session clearing still prevents reuse of the stale GAIA session.
    }

    clearAuthState();
    window.location.assign(createAdminCredentialReauthenticationUrl());
  };

  const filter = createFilterOptions<User>({
    stringify: (option) =>
      `${option.id} ${option.email ?? ''} ${option.name ?? ''}`,
  });

  return (
    <>
      <AdminPageHeader
        title="API Keys"
        description="Manage platform credentials and bot service access."
        count={`${apiKeys.length} ${apiKeys.length === 1 ? 'credential' : 'credentials'}`}
        actions={<>
          <Button variant="outlined" startIcon={<KeyOutlinedIcon />} onClick={() => setCreateOpen(true)}>Create API Key</Button>
          <Button variant="contained" startIcon={<SmartToyOutlinedIcon />} onClick={() => setBotServiceOpen(true)}>Create Bot Service</Button>
        </>}
      />
      <p className="admin-table-hint">Scroll horizontally to see all columns and actions.</p>
      <Paper className="admin-table-card" elevation={0}>
        <div className="admin-table-toolbar">
          <TextField fullWidth size="small" placeholder="Search by name, key ID, or user ID"
            value={apiKeySearch} onChange={(event) => onSearchChange(event.target.value)}
            slotProps={{
              htmlInput: { 'aria-label': 'Search API keys' },
              input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> },
            }}
          />
          <span className="admin-table-toolbar__count">{filtered.length} {filtered.length === 1 ? 'credential' : 'credentials'}</span>
        </div>
        <DataGrid rows={filtered} columns={columns} getRowId={(row) => row.id}
          initialState={{ pagination: { paginationModel: { pageSize: 10, page: 0 } } }}
          pageSizeOptions={[10, 25, 50]} disableRowSelectionOnClick autoHeight
          slots={{ noRowsOverlay: () => <AdminEmptyState title={apiKeySearch ? 'No matching credentials' : 'No credentials yet'} description={apiKeySearch ? 'Try another name, key ID, or user ID.' : 'Create an API key or bot service to get started.'} /> }}
        />
      </Paper>

      <Dialog open={createOpen} onClose={() => { if (!creating) setCreateOpen(false); }} fullWidth maxWidth="sm">
        <DialogTitle>Create API Key</DialogTitle>
        <DialogContent dividers sx={{ px: 3, py: 2 }}>
          <TextField
            label="API Key Name"
            required
            autoFocus
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            margin="normal"
            fullWidth
          />
          <Autocomplete
            options={genericKeyOwners}
            filterOptions={filter}
            getOptionLabel={(u) =>
              u
                ? `${u.email || u.name || 'Unnamed'} (${u.role})${u.provider === 'service' ? ' [Service]' : ''}`
                : ''
            }
            renderOption={(props, option) => (
              <li {...props} key={option.id}>
                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                  <Typography variant="body2">
                    {option.email || option.name || 'Unnamed'} ({option.role}) {option.provider === 'service' && '[Service]'}
                  </Typography>
                  <Typography variant="caption" sx={{ opacity: 0.65 }}>
                    ID: {option.id}
                  </Typography>
                </Box>
              </li>
            )}
            value={users.find((u) => u.id === selectedUserId) || null}
            onChange={(_, val) => setSelectedUserId(val?.id ?? '')}
            renderInput={(params) => (
              <TextField {...params} label="User (optional)" variant="outlined" margin="normal" />
            )}
            isOptionEqualToValue={(option, value) => option.id === value.id}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setCreateOpen(false)} disabled={creating}>Cancel</Button>
          <Button onClick={handleCreateKey} disabled={creating || !keyName.trim()} variant="contained">
            {creating ? 'Creating...' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={botServiceOpen} onClose={() => { if (!creating) setBotServiceOpen(false); }} fullWidth maxWidth="sm">
        <DialogTitle>Create Bot Service</DialogTitle>
        <DialogContent dividers sx={{ display: 'grid', gap: 2 }}>
          <TextField
            autoFocus
            fullWidth
            label="Service name"
            required
            value={botServiceName}
            onChange={(event) => setBotServiceName(event.target.value)}
          />
          <Typography variant="body2" color="text.secondary">
            Your bot uses this key to connect linked Discord, Slack, or Telegram accounts to GAIA.
          </Typography>
          {botServiceOpen && <BotServiceVerificationNotice onSetUpPasskey={handleOpenSecurity} />}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBotServiceOpen(false)} disabled={creating}>Cancel</Button>
          <Button variant="contained" disabled={creating || !botServiceName.trim()} onClick={handleCreateBotService}>
            {creating ? 'Creating...' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(createdKeyValue)} onClose={() => setCreatedKeyValue(null)} fullWidth maxWidth="sm">
        <DialogTitle>API Key Created</DialogTitle>
        <DialogContent dividers sx={{ px: 3, py: 2 }}>
          <Typography gutterBottom>
            This is your new API key. You <strong>won’t be able to view it again</strong>, so make sure to copy it now.
          </Typography>
          <Box
            sx={{
              p: 2,
              bgcolor: 'var(--admin-raised)',
              borderRadius: 1,
              fontFamily: 'monospace',
              wordBreak: 'break-all',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <Typography sx={{ mr: 2, minWidth: 0, overflowWrap: 'anywhere', fontFamily: 'monospace' }}>
              {createdKeyValue}
            </Typography>
            <Button
              size="small"
              onClick={() => void copyTextToClipboard(createdKeyValue!, 'Copied to clipboard')}
              variant="outlined"
            >
              Copy
            </Button>
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setCreatedKeyValue(null)} variant="contained">
            Done
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(removeServiceUserId)} onClose={() => { if (!creating) setRemoveServiceUserId(null); }} fullWidth maxWidth="sm">
        <DialogTitle>Remove Bot Service</DialogTitle>
        <DialogContent dividers>
          <Typography>
            Remove <strong>{users.find(user => user.id === removeServiceUserId)?.name || removeServiceUserId}</strong> and all of its credentials? Running bot processes will lose access immediately.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRemoveServiceUserId(null)} disabled={creating}>Cancel</Button>
          <Button color="error" variant="contained" onClick={handleRemoveBotService} disabled={creating}>{creating ? 'Removing...' : 'Remove'}</Button>
        </DialogActions>
      </Dialog>

      <AdminConfirmationDialog open={credentialConfirmation !== null}
        title={credentialConfirmation?.kind === 'rotate_bot_service_key' ? 'Rotate bot service key' : 'Revoke API key'}
        confirmLabel={credentialConfirmation?.kind === 'rotate_bot_service_key' ? 'Rotate key' : 'Revoke key'}
        onCancel={() => setCredentialConfirmation(null)} onConfirm={() => {
          if (!credentialConfirmation) return;
          const action = credentialConfirmation;
          setCredentialConfirmation(null);
          void runPrivilegedAction(action);
        }}>
        <strong>{apiKeys.find(key => key.id === credentialConfirmation?.keyId)?.name || credentialConfirmation?.keyId}</strong>
        {credentialConfirmation?.kind === 'rotate_bot_service_key'
          ? ' will receive a new key. The current key will stop working immediately; update the bot with the replacement key.'
          : ' will stop working immediately. Applications using this key will lose access.'}
      </AdminConfirmationDialog>

      <Dialog
        open={Boolean(pendingPrivilegedAction)}
        onClose={() => {
          if (!verifyingPasskey) {
            setPendingPrivilegedAction(null);
            setAssuranceChallenge(null);
          }
        }}
        fullWidth
        maxWidth="sm"
        slotProps={{
          paper: {
            sx: {
              backgroundImage: 'none',
              border: '1px solid',
              borderColor: 'divider',
            },
          },
        }}
      >
        <DialogTitle>Additional Verification</DialogTitle>
        <DialogContent dividers sx={{ py: 2.5 }}>
          <Alert
            severity={!passkeysSupported ? 'warning' : 'info'}
            variant="outlined"
            sx={{ alignItems: 'center' }}
          >
            {getAssuranceGuidance(assuranceChallenge, hasEnrolledPasskey, passkeysSupported)}
          </Alert>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button disabled={verifyingPasskey} onClick={() => {
            setPendingPrivilegedAction(null);
            setAssuranceChallenge(null);
          }} sx={{ textTransform: 'none' }}>Cancel</Button>
          {assuranceChallenge?.requiredLevel === 'elevated' && hasEnrolledPasskey && passkeysSupported && (
            <Button
              startIcon={<FingerprintIcon />}
              disabled={verifyingPasskey}
              onClick={() => void handleVerifyWithPasskey()}
              sx={{ textTransform: 'none' }}
            >
              {verifyingPasskey ? 'Verifying...' : 'Verify with Passkey'}
            </Button>
          )}
          <VerificationActionButton
            challenge={assuranceChallenge}
            hasEnrolledPasskey={hasEnrolledPasskey}
            passkeysSupported={passkeysSupported}
            verifyingPasskey={verifyingPasskey}
            onSignInAgain={() => void handleSignInAgain()}
            onOpenSecurity={handleOpenSecurity}
            onVerifyWithPasskey={() => void handleVerifyWithPasskey()}
          />
        </DialogActions>
      </Dialog>
    </>
  );
};

export default ApiKeysSection;
