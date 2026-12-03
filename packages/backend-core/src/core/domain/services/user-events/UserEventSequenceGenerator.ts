export interface UserEventSequenceGenerator {
  next(userId: string): Promise<number>;
}