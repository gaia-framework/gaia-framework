import { RunContextManagementError } from './RunContextManagementError.js';

/** The adapter cannot count this content, rather than lacking context support entirely. */
export class RunContextContentUnsupportedError extends RunContextManagementError {
  constructor() {
    super('unsupported');
  }
}
