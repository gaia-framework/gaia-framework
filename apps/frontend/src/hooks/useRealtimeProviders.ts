import { useCallback, useEffect, useState } from 'react';
import type { RealtimeProviderInfo } from '@gaia-framework/browser-sdk';
import { useServices } from './useServices';
import logger from '../utils/logger';

export function useRealtimeProviders() {
  const { realtimeService } = useServices();
  const [providers, setProviders] = useState<RealtimeProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await realtimeService.listProviders();
      setProviders(response.providers.filter(provider => provider.enabled));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load realtime providers.';
      setError(message);
      logger.error('Failed to load realtime providers:', err);
    } finally {
      setLoading(false);
    }
  }, [realtimeService]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    providers,
    loading,
    error,
    refresh,
  };
}
