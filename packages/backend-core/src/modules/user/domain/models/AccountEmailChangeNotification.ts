export interface AccountEmailChangeNotification {
  id: string;
  reservationId: string;
  userId: string;
  recipient: 'old' | 'new';
  email: string;
  userName?: string;
  attemptCount: number;
}
