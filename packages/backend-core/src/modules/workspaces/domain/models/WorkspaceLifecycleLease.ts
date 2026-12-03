/** The current lifecycle owner and SQL generation, independently of the runner being stopped. */
export interface WorkspaceLifecycleLease {
  workspaceId: string;
  owner: string;
  generation: number;
}
