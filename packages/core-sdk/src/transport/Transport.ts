import type { GaiaAuthOptions } from '../types';

export interface TransportOptions {
  endpoint: string;
  auth?: GaiaAuthOptions;
}

export interface Transport {
  request(
    path: string,
    init: RequestInit,
    token?: string
  ): Promise<Response>;
  setAuth?(auth?: GaiaAuthOptions): void;
  clearAuth?(): void;
}
