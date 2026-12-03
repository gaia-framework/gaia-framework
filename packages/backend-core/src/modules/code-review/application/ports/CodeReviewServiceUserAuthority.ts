export interface CodeReviewServiceUserAuthority {
  isActiveServiceUser(userId: string): Promise<boolean>;
}

