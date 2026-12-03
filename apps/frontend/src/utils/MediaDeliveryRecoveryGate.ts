export class MediaDeliveryRecoveryGate {
  private readonly recoveringMediaIds = new Set<string>();

  beginRecovery(mediaId: string): boolean {
    if (this.recoveringMediaIds.has(mediaId)) return false;
    this.recoveringMediaIds.add(mediaId);
    return true;
  }

  markDeliveryReady(mediaId?: string): void {
    if (mediaId) this.recoveringMediaIds.delete(mediaId);
  }

  markRecoveryFailed(mediaId?: string): void {
    if (mediaId) this.recoveringMediaIds.delete(mediaId);
  }

  reset(): void {
    this.recoveringMediaIds.clear();
  }
}
