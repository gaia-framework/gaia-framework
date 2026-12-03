/** A valid current report has no matching pinned closed policy tuple. This is not authentication or SQL failure. */
export class ClosedMachineCapacityReportUnavailableError extends Error {
  constructor() {
    super('Closed machine capacity report is unavailable');
    this.name = 'ClosedMachineCapacityReportUnavailableError';
  }
}
