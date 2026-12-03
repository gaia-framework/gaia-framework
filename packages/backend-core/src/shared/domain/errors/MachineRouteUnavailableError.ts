/** A missing/replaced transport observation, never permission to use an old route or retry an effect. */
export class MachineRouteUnavailableError extends Error {
  readonly code = 'machine_route_unavailable';

  constructor(kind: 'authority' | 'observation' = 'authority') {
    super(kind === 'observation' ? 'Machine storage or connection observation is unavailable' : 'Machine connection authority is unavailable');
    this.name = 'MachineRouteUnavailableError';
  }
}
