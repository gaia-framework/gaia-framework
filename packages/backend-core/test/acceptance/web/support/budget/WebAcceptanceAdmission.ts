export interface WebAcceptanceAdmissionRejection {
  readonly type: 'web_acceptance_admission_rejected';
  readonly phase: 'pre_dispatch';
  readonly kind: 'model' | 'search' | 'extract';
  readonly cents: 5 | 25 | 50 | 75;
  readonly reason: 'ceiling_exhausted' | 'reservation_failed';
}

export interface WebAcceptanceRequestLimitRejection {
  readonly type: 'web_acceptance_request_limit_rejected';
  readonly phase: 'pre_dispatch';
  readonly kind: 'model';
  readonly reason: 'input_limit';
  readonly actualBytes: number;
  readonly maxBytes: number;
  readonly reservationAttempted: false;
}

/** Input limits are local rejections, never reserved or dispatched attempts. */
export function isWebAcceptanceRequestLimitRejection(value: unknown): value is WebAcceptanceRequestLimitRejection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const event = value as Record<string, unknown>;

  if (!hasExactFields(event, ['actualBytes', 'kind', 'maxBytes', 'phase', 'reason', 'reservationAttempted', 'type'])) return false;

  return event.type === 'web_acceptance_request_limit_rejected' && event.phase === 'pre_dispatch'
    && event.kind === 'model' && event.reason === 'input_limit' && event.reservationAttempted === false
    && (event.maxBytes === 90_000 || event.maxBytes === 200_000)
    && typeof event.actualBytes === 'number' && Number.isSafeInteger(event.actualBytes) && event.actualBytes > event.maxBytes;
}

/** Only this redacted harness IPC event classifies a reservation admission failure. */
export function isWebAcceptanceAdmissionRejection(value: unknown): value is WebAcceptanceAdmissionRejection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const event = value as Record<string, unknown>;

  if (!hasExactFields(event, ['cents', 'kind', 'phase', 'reason', 'type'])) return false;

  return event.type === 'web_acceptance_admission_rejected' && event.phase === 'pre_dispatch'
    && validAdmissionCost(event.kind, event.cents) && validAdmissionReason(event.reason);
}

function hasExactFields(event: Record<string, unknown>, expected: readonly string[]): boolean {
  const fields = Object.keys(event);

  return fields.length === expected.length && fields.every(field => expected.includes(field));
}

function validAdmissionCost(kind: unknown, cents: unknown): boolean {
  if (kind === 'model') return cents === 25 || cents === 50 || cents === 75;

  return (kind === 'search' || kind === 'extract') && cents === 5;
}

function validAdmissionReason(reason: unknown): boolean {
  return reason === 'ceiling_exhausted' || reason === 'reservation_failed';
}

export function webAcceptanceCaseOutcome(errors: readonly string[], unsafeToContinue: boolean,
  admissionRejections: readonly WebAcceptanceAdmissionRejection[], requestLimitRejections: readonly WebAcceptanceRequestLimitRejection[] = []) {
  const contaminated = admissionRejections.length > 0;
  const reportedErrors = contaminated
    ? [...errors, 'Harness budget admission rejected before dispatch; this case cannot qualify provider quality'] : [...errors];

  if (requestLimitRejections.length) reportedErrors.push('Harness request input limit rejected before reservation or dispatch; this case cannot qualify provider quality');

  return {
    status: reportedErrors.length ? 'failed' : 'passed', errors: reportedErrors,
    stopSuite: unsafeToContinue || contaminated,
    ...(contaminated ? { qualificationFailure: 'harness_budget_admission', admissionRejections } : {}),
    ...(requestLimitRejections.length ? { requestLimitRejections,
      ...(!contaminated ? { qualificationFailure: 'harness_request_limit' } : {}) } : {}),
  };
}
