import type { AdminAssuranceAction, AuthClient } from '@gaia-framework/core-sdk';
import crypto from 'node:crypto';
import { createLoopbackCallback, createPkcePair, openBrowser } from './OAuthBrowserFlow.js';

export class CliOperationAuthorizationFlow {
  constructor(
    private readonly authClient: AuthClient,
    private readonly getAccessToken: () => Promise<string>,
  ) {}

  async authorize(
    action: AdminAssuranceAction,
    options: { noBrowser?: boolean; onAuthorizationUrl?: (url: string) => void } = {},
  ): Promise<string> {
    const { verifier, challenge } = createPkcePair();
    const state = crypto.randomBytes(24).toString('base64url');
    const callback = await createLoopbackCallback(300_000);
    try {
      const started = await this.authClient.startCliOperationAuthorization({
        action,
        redirect_uri: callback.redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
      }, await this.getAccessToken());

      options.onAuthorizationUrl?.(started.authorizationUrl);
      if (!options.noBrowser) await openBrowser(started.authorizationUrl).catch(() => undefined);
      const result = await callback.result;
      if (result.state !== state) throw new Error('Operation authorization state mismatch.');
      const exchanged = await this.authClient.exchangeCliOperationAuthorization({
        grant_type: 'authorization_code',
        client_id: 'gaia-admin-cli',
        redirect_uri: callback.redirectUri,
        code: result.code,
        code_verifier: verifier,
      });
      if (exchanged.action !== action) throw new Error('Operation authorization action mismatch.');
      return exchanged.verificationToken;
    } finally {
      await callback.close();
    }
  }
}
