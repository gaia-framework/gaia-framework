export class MachineMaintenancePendingError extends Error {
  constructor() { super('Machine service maintenance requires explicit inspection'); }
}
