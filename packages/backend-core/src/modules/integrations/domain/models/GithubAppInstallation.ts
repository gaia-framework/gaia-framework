export type GithubAppInstallationStatus = "active" | "suspended" | "deleted";

export interface GithubAppInstallation {
  readonly appProfile: string;
  readonly providerInstallationId: string;
  readonly providerAccountId: string;
  readonly providerAccountLogin: string;
  readonly providerAccountType: string;
  readonly repositorySelection: "all" | "selected";
  readonly permissions: Readonly<Record<string, string>>;
  readonly status: GithubAppInstallationStatus;
  readonly statusChangedAt: Date;
  readonly installedAt: Date;
  readonly suspendedAt?: Date | null;
  readonly deletedAt?: Date | null;
  readonly lastVerifiedAt?: Date | null;
}
