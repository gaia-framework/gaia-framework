import { MachineChannelConnectionFenceSchema, MachineChannelIdentitySchema, type MachineChannelConnectionFence } from '@gaia-framework/workspace-machine-protocol';

/** Persisted accepting route identity. No token, operation payload or private authority crosses routing. */
export interface MachineRouteAddress {
  readonly connection: MachineChannelConnectionFence;
  readonly ownerInstanceId: string;
  readonly routeRegistrationId: string;
}
export interface MachineRoutedCurrent {
  readonly kind: 'current-v3';
  readonly address: MachineRouteAddress;
  readonly dispatchState: 'active' | 'quiescing';
  readonly handoverId: string | null;
  readonly expiresAt: Date;
  readonly credentialEpoch: number;
  readonly assignmentGeneration: number;
  readonly commitId: string | null;
}
/** Legacy is an explicit SQL classification, never a fallback from a missing/expired v3 head. */
export type MachineRouteResolution = MachineRoutedCurrent | { readonly kind: 'legacy' } | { readonly kind: 'unavailable' };

/** Inject only for workspace-machine routing. SQL, not Redis INCR or local maps, owns v3 F/R.
 * Implementations join current owner/session/credential/assignment under one DB clock snapshot.
 * An absent port must refuse required v3 composition; it must not select the legacy resolver. */
export interface MachineRoutedConnectionAuthority {
  resolve(machineId: string): Promise<MachineRouteResolution>;
  /** Compare every F/R field again after awaited work, on both sending and receiving API.
   * Dispatch additionally requires active; management may use the exact quiescing predecessor.
   * A routed close uses current authority too; historical cleanup disposes only its exact local slot. */
  assertCurrent(expected: MachineRouteAddress, access: 'dispatch' | 'management' | 'close'): Promise<MachineRoutedCurrent>;
}

/** Canonical bounded descriptor copy only. Possession does not prove a live registered route or SQL head. */
export function copyMachineRouteAddress(input: unknown): MachineRouteAddress {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid machine route address');
  const value = input as Record<string, unknown>;
  const keys = Object.keys(value);
  if (keys.length !== 3 || keys.some(key => !['connection', 'ownerInstanceId', 'routeRegistrationId'].includes(key))
    || typeof value.ownerInstanceId !== 'string' || value.ownerInstanceId.length < 1 || value.ownerInstanceId.length > 200) {
    throw new Error('Invalid machine route address');
  }
  const connection = MachineChannelConnectionFenceSchema.safeParse(value.connection), registration = MachineChannelIdentitySchema.safeParse(value.routeRegistrationId);
  if (!connection.success || !registration.success || registration.data !== value.routeRegistrationId) throw new Error('Invalid machine route address');

  return { connection: { ...connection.data }, ownerInstanceId: value.ownerInstanceId, routeRegistrationId: registration.data };
}