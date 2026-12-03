import { AssuranceAction, AssuranceRequirement } from '../../../models/Assurance.js';

export interface AssurancePolicyService {
  isEnabled(): boolean;
  getRecentAuthMaxAgeMinutes(): number;
  getRequirement(action: AssuranceAction): AssuranceRequirement;
  listProtectedActions(): AssuranceRequirement[];
}
