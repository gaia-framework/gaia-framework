export interface UserAccessProfile {
  id: string;
  email?: string;
  status: "pending" | "confirmed" | "active" | "pending_deletion" | "purged";
  identities: Array<{
    provider: string;
    providerUserId: string;
    providerUsername?: string;
    providerDisplayName?: string;
    email?: string;
    verifiedAt?: Date;
  }>;
}

export interface UserAccessService {
  getProfile(userId: string): Promise<UserAccessProfile | null>;
}
