export interface ConnectedDeviceCredentialPrincipal {
  userId: string;
  deviceId: string;
  keyPrefix: string;
}

export interface ConnectedDeviceCredentialAuthService {
  authenticateDeviceKey(rawDeviceKey: string): Promise<ConnectedDeviceCredentialPrincipal>;
}
