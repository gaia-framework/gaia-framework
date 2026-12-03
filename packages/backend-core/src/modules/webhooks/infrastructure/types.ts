export type WebhookJob = {
  provider: string;
  event: string;
  payload: any
};

export interface QueuedWebhookJob extends WebhookJob {
  id: string;
  createdAt: number;
}

export interface WebhookProviderHandler {
  readonly provider: string;
  handle(event: string, payload: any, abortSignal?: AbortSignal): Promise<void>;
};
