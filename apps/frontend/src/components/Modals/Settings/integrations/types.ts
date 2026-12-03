import type { IconType } from 'react-icons';
import type { Integration } from '../../../../services/IntegrationsService';

export type AvailableIntegration = Integration;

export type ProviderInfo = {
  label: string;
  color: string;
  Icon: IconType;
};

export interface ConnectedAccount extends Integration {
  isPrimary?: boolean;
  authType?: string;
  metadata?: Record<string, any>;
}

export type DisconnectModalState = {
  provider: string;
  providerAccountId: string;
  providerAccountUsername: string;
  authType?: string;
};
