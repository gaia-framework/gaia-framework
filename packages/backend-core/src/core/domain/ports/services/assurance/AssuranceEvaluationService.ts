import { AssuranceAction, AssuranceContext, AssuranceEvaluationResult } from '../../../models/Assurance.js';

export interface AssuranceEvaluationService {
  evaluate(action: AssuranceAction, context: AssuranceContext, purpose?: 'enforce' | 'preview'): AssuranceEvaluationResult;
}
