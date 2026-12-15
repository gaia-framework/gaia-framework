import { AppError } from '../../../../shared/types/errorTypes.js';

// Only an explicit precondition failure or a rejected atomic write proves that
// the requested change did not happen. Storage and dispatch failures stay uncertain.
export class UnappliedSituation extends AppError {}
