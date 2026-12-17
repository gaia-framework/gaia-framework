import { Transport } from "../transport/Transport";
import { RequestOptions } from "../types";
import type { GetRealtimeProvidersResponse } from "../models/realtime";

export class RealtimeClient {
  constructor(private readonly transport: Transport) {}

  async getProviders(options?: RequestOptions): Promise<GetRealtimeProvidersResponse> {
    const response = await this.transport.request('/realtime/providers', {
      method: 'GET'
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get realtime providers: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async getEphemeralSessionToken(options?: RequestOptions) {
    const response = await this.transport.request('/realtime/sessions', { 
      method: 'POST'
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get ephemeral session token: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async startSession(sdpOffer: string, options?: RequestOptions & { voice?: string }) {
    const voice = options?.voice?.trim();
    const response = await this.transport.request('/realtime', { 
      method: 'POST',
      body: voice ? JSON.stringify({ offer: sdpOffer, voice }) : sdpOffer,
      headers: {
        'Content-Type': voice ? 'application/json' : 'application/sdp'
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to start session: ${response.status} ${response.statusText}`);
    }

    return response.text();
  }
}
