import { AppError } from '../../../../shared/types/errorTypes.js';

export class LastOwnerRequiredError extends AppError {
  constructor() {
    super(409, 'At least one active owner with a usable sign-in method is required.', {
      code: 'last_owner_required',
    });
    this.name = 'LastOwnerRequiredError';
  }
}

export class OwnerBootstrapError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OwnerBootstrapError';
  }
}

export class OwnerBootstrapConcurrencyError extends OwnerBootstrapError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OwnerBootstrapConcurrencyError';
  }
}
