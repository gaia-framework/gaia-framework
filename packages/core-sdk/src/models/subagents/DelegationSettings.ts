/** Saved delegation preference; server policy and client support also apply. */
export interface DelegationSettings {
  enabled: boolean;
  mode?: 'standard' | 'team';
  /** Optional preset ID, resolved when the team is created. */
  teamId?: string;
}
