import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';

export interface WorkspaceAccount<C extends string, S extends string> {
  providerAccountId: string;
  enabledCapabilities: C[];
  grantedCapabilities: C[];
  isDefaultFor: S[];
  reconnectRequired?: boolean;
  revocationPending?: boolean;
}

export interface WorkspaceTransaction {
  txnId: string;
  provider: string;
  status: 'pending' | 'connected' | 'failed';
  providerAccountId?: string;
}

export interface WorkspaceConnectionService<C extends string, S extends string, A extends WorkspaceAccount<C, S>> {
  list(): Promise<{ accounts: A[]; defaults: Partial<Record<S, string>> }>;
  transaction(id: string): Promise<WorkspaceTransaction>;
  start(input: { capabilities: C[]; providerAccountId?: string; redirectUri: string }): Promise<{ txnId: string; url: string }>;
  save(id: string, capabilities: C[], capabilityVersion?: 2): Promise<unknown>;
  setDefault(service: S, id: string): Promise<unknown>;
  disconnect(id: string): Promise<unknown>;
}

const legacyCapabilities = new Set([
  'gmail.read', 'gmail.send', 'drive.read', 'outlook.read', 'outlook.send', 'onedrive.read',
  'calendar.read', 'calendar.write',
]);
const callbackKeys = ['integrationTxnId', 'integrationProvider', 'integrationStatus', 'error', 'errorCode'];
const redirect = (url: string) => window.location.assign(url);
const replaceHistoryUrl = (url: URL) => window.history.replaceState(window.history.state, '', url);

function callbackTransaction(provider: string, storageKey: string): { id?: string; invalid: boolean } {
  const query = new URL(window.location.href).searchParams;
  const callbackProvider = query.get('integrationProvider');
  if (callbackProvider !== provider && (callbackProvider === 'google' || callbackProvider === 'microsoft'))
    return { invalid: false };

  const ids = query.getAll('integrationTxnId');
  if (!ids.length) return { invalid: false };

  const id = ids[0];

  return {
    id,
    invalid: ids.length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/u.test(id)
      || query.getAll('integrationProvider').length !== 1 || callbackProvider !== provider
      || id !== sessionStorage.getItem(storageKey),
  };
}

function canonicalAccounts<C extends string, S extends string, A extends WorkspaceAccount<C, S>>(
  result: { accounts: A[]; defaults: Partial<Record<S, string>> },
  services: readonly S[]
): A[] {
  return result.accounts.map(account => ({
    ...account,
    isDefaultFor: services.filter(service => result.defaults[service] === account.providerAccountId),
  }));
}

function completeCallback(
  transaction: WorkspaceTransaction,
  accounts: WorkspaceAccount<string, string>[],
  label: string,
  storageKey: string,
): string | undefined {
  if (sessionStorage.getItem(storageKey) !== transaction.txnId) return;
  if (transaction.status === 'pending') return `${label} authorization is still pending.`;

  if (transaction.status === 'failed') {
    sessionStorage.removeItem(storageKey);
    return `${label} authorization was not completed. Review your connections and try again.`;
  }

  const account = accounts.find(item => item.providerAccountId === transaction.providerAccountId);
  if (transaction.status !== 'connected' || !account) throw new Error('The connected account was not found.');

  sessionStorage.removeItem(storageKey);
  // The account controls already show current permission and reconnect warnings.
  if (account.reconnectRequired || account.revocationPending
    || account.enabledCapabilities.some(capability => !account.grantedCapabilities.includes(capability))) return;

  toast.success(`${label} connection updated.`, { autoClose: 3000 });
}

export function useWorkspaceIntegrations<C extends string, S extends string, A extends WorkspaceAccount<C, S>>(
  service: WorkspaceConnectionService<C, S, A>,
  options: { provider: 'google' | 'microsoft'; label: string; storageKey: string; services: readonly S[] },
  navigate = redirect,
  authorizationAvailable = true,
  replaceCallbackUrl = replaceHistoryUrl,
) {
  const { provider, label, storageKey, services } = options;
  const [accounts, setAccounts] = useState<A[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [unverifiedAccountIds, setUnverifiedAccountIds] = useState<string[]>([]);
  const [callback] = useState(() => callbackTransaction(provider, storageKey));
  const operating = useRef(false);
  const lifecycle = useRef({ active: false });

  useEffect(() => {
    const current = { active: true };
    lifecycle.current = current;
    operating.current = false;
    setBusy(false);

    return () => { current.active = false; };
  }, [service, provider]);

  const refresh = useCallback(async (isCurrent: () => boolean) => {
    const accounts = canonicalAccounts(await service.list(), services);

    if (isCurrent()) {
      setAccounts(accounts);
      setUnverifiedAccountIds([]);
    }

    return accounts;
  }, [service, services]);

  useEffect(() => {
    let active = true;

    const verify = callback.id !== undefined && callback.id === sessionStorage.getItem(storageKey);
    if (verify || callback.invalid) {
      const url = new URL(window.location.href);
      callbackKeys.forEach(key => url.searchParams.delete(key));
      replaceCallbackUrl(url);
    }

    async function load() {
      let transaction: WorkspaceTransaction | undefined;

      try {
        if (callback.invalid) throw new Error('Uncorrelated callback');

        if (verify && callback.id) {
          transaction = await service.transaction(callback.id);
          if (transaction.txnId !== callback.id || transaction.provider !== provider) throw new Error('Uncorrelated transaction');
        }
      } catch {
        if (active) setError(`This ${label} callback could not be verified for the connection started in this browser tab.`);

        transaction = undefined;
      }

      try {
        const accounts = canonicalAccounts(await service.list(), services);
        if (!active) return;

        setAccounts(accounts);

        if (transaction) setNotice(completeCallback(transaction, accounts, label, storageKey));
      } catch {
        if (active) setError(`${label} connections could not be verified or loaded. Refresh and try again.`);
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();

    return () => { active = false; };
  }, [service, callback, provider, label, storageKey, services, replaceCallbackUrl]);

  async function perform(action: (isCurrent: () => boolean) => Promise<unknown>) {
    const current = lifecycle.current;
    const isCurrent = () => current.active && lifecycle.current === current;
    if (!isCurrent() || operating.current) return;

    operating.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);

    try {
      await action(isCurrent);
      if (!isCurrent()) return;

      await refresh(isCurrent);
    } catch {
      if (!isCurrent()) return;

      setError(`The ${label} connection could not be updated. Check its status below and try again.`);

      try {
        await refresh(isCurrent);
      } catch {
        if (!isCurrent()) return;

        setUnverifiedAccountIds(ids => [...new Set([...ids, ...accounts.map(account => account.providerAccountId)])]);
        setError('The operation failed and account status could not be refreshed. Reload before trying again.');
      }
    } finally {
      if (isCurrent()) {
        operating.current = false;
        setBusy(false);
      }
    }
  }

  function saveCapabilities(id: string, capabilities: C[]) {
    // Old servers reject extra fields. Include the version when removing the last Desk grant, too.
    const previous = accounts.find(account => account.providerAccountId === id)?.enabledCapabilities ?? [];
    const hasDesk = [...previous, ...capabilities].some(permission => !legacyCapabilities.has(permission));

    return hasDesk ? service.save(id, capabilities, 2) : service.save(id, capabilities);
  }

  function connect(capabilities: C[], providerAccountId?: string) {
    if (!authorizationAvailable || !capabilities.length || (providerAccountId && unverifiedAccountIds.includes(providerAccountId))
      || accounts.some(account => account.providerAccountId === providerAccountId && account.revocationPending)) return;

    return perform(async isCurrent => {
      if (providerAccountId) {
        await saveCapabilities(providerAccountId, capabilities);
        if (!isCurrent()) return;
      }

      const result = await service.start({
        capabilities, providerAccountId, redirectUri: `${window.location.origin}/#settings/integrations`,
      });

      if (!isCurrent()) return;

      sessionStorage.setItem(storageKey, result.txnId);
      navigate(result.url);
    });
  }

  return {
    accounts, busy, loading, error, notice, connect, authorizationAvailable, unverifiedAccountIds,
    refresh: () => perform(async () => undefined),
    save: (id: string, value: C[]) => {
      if (!authorizationAvailable || unverifiedAccountIds.includes(id)
        || accounts.some(account => account.providerAccountId === id && account.revocationPending)) return;

      return perform(() => saveCapabilities(id, value));
    },
    setDefault: (name: S, id: string) => {
      if (!authorizationAvailable || unverifiedAccountIds.includes(id)
        || accounts.some(account => account.providerAccountId === id && account.revocationPending)) return;

      return perform(() => service.setDefault(name, id));
    },
    disconnect: (id: string) => {
      if (operating.current) return Promise.resolve();

      setUnverifiedAccountIds(ids => [...new Set([...ids, id])]);

      return perform(() => service.disconnect(id));
    },
  };
}
