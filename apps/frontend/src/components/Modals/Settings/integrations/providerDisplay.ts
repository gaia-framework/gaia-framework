import { FaGithub, FaGoogle, FaMicrosoft, FaPlug, FaServer, FaSpotify, FaTwitter } from 'react-icons/fa';
import type { ProviderInfo } from './types';

const providerDisplay: Record<string, ProviderInfo> = {
  mcp: { label: 'MCP servers', color: '#337db0', Icon: FaServer },
  google: { label: 'Google', color: '#4285f4', Icon: FaGoogle },
  microsoft: { label: 'Microsoft', color: '#0078d4', Icon: FaMicrosoft },
  github: { label: 'GitHub', color: '#24292f', Icon: FaGithub },
  x: { label: 'X', color: '#1d9bf0', Icon: FaTwitter },
  spotify: { label: 'Spotify', color: '#1db954', Icon: FaSpotify },
};

export const getProviderInfo = (provider: string, name?: string): ProviderInfo => {
  return (
    Object.hasOwn(providerDisplay, provider) ? providerDisplay[provider] : {
      label: name?.trim() || provider,
      color: '#64748b',
      Icon: FaPlug,
    }
  );
};
