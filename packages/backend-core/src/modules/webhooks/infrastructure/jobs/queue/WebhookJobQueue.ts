import { WebhookJob } from "../../types.js";

export interface WebhookJobQueue {
  provider: string;
  name: string;
  addJob(job: WebhookJob, options?: { jobId?: string }): Promise<string>;
}
