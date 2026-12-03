import { createHash, randomUUID } from 'node:crypto';
import type { HumanSocketAuthority, SocketRenewalBinding, SocketRenewalSigner } from '../../../../shared/types/WebSocketRenewal.js';

type Reply = {
  type: 'connection.auth.renewed';
  id: string;
  payload: {
    connectionId: string;
    revision: number;
    expiresAt: number;
    challenge: string;
  }
};

/** One socket owns its authority revision. It never changes voice/media generations. */
export class WebSocketConnectionAuthorization {
  private revision = 0;
  private nonce: string;
  private challenge?: string;
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly receipts = new Map<string, { digest: string; reply: Reply }>();

  constructor(
    private readonly connectionId: string,
    private readonly route: string,
    private authority: HumanSocketAuthority,
    private readonly signer: SocketRenewalSigner,
    private readonly validate: (authority: HumanSocketAuthority) => Promise<void>,
    private readonly now: () => number = Date.now,
    private readonly nonceFactory: () => string = randomUUID
  ) {
    this.nonce = nonceFactory();
  }

  offer() {
    this.requireOpen();
    this.challenge ??= this.signer.challenge(this.binding());

    return {
      type: 'connection.auth.challenge' as const,
      payload: {
        connectionId: this.connectionId,
        revision: this.revision,
        expiresAt: this.authority.expiresAt,
        challenge: this.challenge,
      }
    };
  }

  async assertAuthorized(): Promise<void> {
    for (; ;) {
      const revision = this.revision;

      try {
        this.requireOpen();

        await this.validate(this.authority);

        this.requireOpen();
      } catch (error) {
        if (!this.closed && revision !== this.revision)
          continue;

        throw error;
      }

      if (revision === this.revision)
        return;
    }
  }

  renew(command: { id: string; grant: string }): Promise<Reply> {
    const operation = this.queue.catch(() => undefined).then(() => this.apply(command));
    this.queue = operation;

    return operation;
  }

  close(): void {
    this.closed = true;
    this.receipts.clear();
    this.challenge = undefined;
  }

  private async apply(command: { id: string; grant: string }): Promise<Reply> {
    this.requireOpen();

    if (typeof command.id !== 'string' || !command.id.length || command.id.length > 128
      || typeof command.grant !== 'string' || command.grant.length > 12_000)
      throw new Error('Invalid renewal command');

    const digest = createHash('sha256').update(command.grant).digest('hex');
    const receipt = this.receipts.get(command.id);

    if (receipt) {
      if (receipt.digest !== digest)
        throw new Error('Renewal command was changed');

      await this.assertAuthorized();

      return receipt.reply;
    }

    const binding = this.binding();
    const grant = this.signer.accept(command.grant, binding);

    if (grant.revision !== this.revision || grant.nonce !== this.nonce)
      throw new Error('Stale socket renewal');

    await this.validate(grant.authority);

    this.requireOpen();
    // The renewal lane is serialized; close and expiry remain authoritative while validation awaits.
    const nextBinding = {
      ...binding,
      authority: grant.authority,
      revision: this.revision + 1,
      nonce: this.nonceFactory()
    };
    const challenge = this.signer.challenge(nextBinding);
    this.authority = nextBinding.authority;
    this.revision = nextBinding.revision;
    this.nonce = nextBinding.nonce;
    this.challenge = challenge;
    const reply: Reply = { type: 'connection.auth.renewed', id: command.id, payload: this.offer().payload };
    this.receipts.set(command.id, { digest, reply });

    if (this.receipts.size > 8)
      this.receipts.delete(this.receipts.keys().next().value!);

    return reply;
  }

  private binding(): SocketRenewalBinding {
    return {
      connectionId: this.connectionId,
      route: this.route,
      revision: this.revision,
      nonce: this.nonce,
      authority: this.authority
    };
  }

  private requireOpen() {
    if (this.closed || this.authority.expiresAt <= this.now())
      throw new Error('Socket authority expired or closed');
  }
}
