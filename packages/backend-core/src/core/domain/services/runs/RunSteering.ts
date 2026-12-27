import type { RunApprovalProvider } from '../../models/runs/RunApproval.js';

/** The execution owner supplies these identifiers. They never come from model output. */
export interface RunSteeringRequest {
  actor: string;
  conversation: string;
  runId: string;
  after: number;
  acknowledgeOnly?: boolean;
}

export interface RunSteeringMessage {
  sequence: number;
  text: string;
}

/** A read is repeatable until the protected continuation advances its sequence. */
export type RunSteering = (request: RunSteeringRequest) => Promise<RunSteeringMessage[]>;

/** One registration per backend container. Unregistering an old owner cannot detach its successor. */
export class RunSteeringSource {
  private source?: RunSteering;

  constructor(readonly userMessage: (provider: RunApprovalProvider, text: string) => unknown) {}

  register(source: RunSteering): () => void {
    const registered: RunSteering = request => source(request);
    this.source = registered;

    return () => {
      if (this.source === registered) this.source = undefined;
    };
  }

  get current(): RunSteering | undefined {
    return this.source;
  }
}
