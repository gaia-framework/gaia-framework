import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { before, describe, it } from 'mocha';
import { createAcceptanceBudget } from '../providers/support/ProviderRequestBudget.js';

const suite = process.env.GAIA_RUN_GOOGLE_WORKSPACE_ACCEPTANCE === 'true' ? describe : describe.skip;

interface Account {
  providerAccountId: string;
  enabledCapabilities: string[];
  grantedCapabilities: string[];
  reconnectRequired: boolean;
}

interface AccountsResponse {
  accounts: Account[];
  defaults: { gmail?: string; drive?: string };
}

suite('Google Workspace authenticated HTTP contract (read only)', function() {
  this.timeout(120_000);
  let baseUrl: URL;
  let ownerToken: string;
  let otherToken: string;
  let gmailAccount: string;
  let driveAccount: string;
  let downloadId: string;
  let downloadHash: string;
  let reserve: ReturnType<typeof createAcceptanceBudget>;

  before(() => {
    baseUrl = new URL(required('GAIA_GOOGLE_ACCEPTANCE_API_BASE_URL').replace(/\/$/, '') + '/');

    assert(['http:', 'https:'].includes(baseUrl.protocol) && !baseUrl.username && !baseUrl.password
      && !baseUrl.search && !baseUrl.hash, 'Use an HTTP(S) API base URL without credentials, query or fragment');
    assert(baseUrl.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname),
      'Non-local acceptance requires HTTPS');
    ownerToken = required('GAIA_GOOGLE_ACCEPTANCE_OWNER_TOKEN');
    otherToken = required('GAIA_GOOGLE_ACCEPTANCE_OTHER_TOKEN');

    assert(ownerToken !== otherToken, 'Provide a separate GAIA account token for ownership checks');
    gmailAccount = required('GAIA_GOOGLE_ACCEPTANCE_GMAIL_ACCOUNT_ID');
    driveAccount = required('GAIA_GOOGLE_ACCEPTANCE_DRIVE_ACCOUNT_ID');

    assert(gmailAccount !== driveAccount, 'Use two different connected Google accounts for per-service defaults');
    downloadId = required('GAIA_GOOGLE_ACCEPTANCE_DOWNLOAD_ID');

    assert(/^[a-zA-Z0-9_-]+$/.test(downloadId), 'Provide a valid synthetic download reference');
    downloadHash = required('GAIA_GOOGLE_ACCEPTANCE_DOWNLOAD_SHA256');

    assert(/^[a-f0-9]{64}$/.test(downloadHash), 'Provide the expected SHA-256 of the synthetic fixture');
    const output = required('GAIA_GOOGLE_ACCEPTANCE_OUTPUT_DIRECTORY');

    assert(path.isAbsolute(output), 'Use an absolute private evidence directory');
    reserve = createAcceptanceBudget(output, { requestLimit: 16, imageLimit: 0 });
  });

  it('shows usable granted capabilities and distinct Gmail and Drive defaults without token metadata', async () => {
    const response = await api('google/accounts', ownerToken);
    const payload = await json<AccountsResponse>(response);

    assert.equal(payload.defaults.gmail === gmailAccount && payload.defaults.drive === driveAccount, true,
      'The configured Gmail and Drive fixture defaults must match');
    assert.equal(Array.isArray(payload.accounts), true, 'Expected connected Google accounts');

    for (const [accountId, capability] of [[gmailAccount, 'gmail.read'], [driveAccount, 'drive.read']]) {
      const account = payload.accounts.find(candidate => candidate.providerAccountId === accountId);

      assert.equal(!!account && !account.reconnectRequired && account.enabledCapabilities.includes(capability!)
        && account.grantedCapabilities.includes(capability!), true, 'Expected a usable fixture capability');
    }

    const serialized = JSON.stringify(payload);

    assert.equal(/"(?:accessToken|refreshToken|clientSecret|credentialVersion|metadata)"\s*:/.test(serialized), false,
      'Account responses must not expose credentials or internal metadata');
  });

  it('keeps synthetic downloads authenticated, owner scoped and byte stable', async () => {
    await api(`google/downloads/${downloadId}`, undefined, 401);
    await api(`google/downloads/${downloadId}`, otherToken, 404);
    const response = await api(`google/downloads/${downloadId}`, ownerToken);

    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.equal(response.headers.get('content-disposition')?.startsWith('attachment;'), true);

    const bytes = Buffer.from(await response.arrayBuffer());

    assert.equal(bytes.length <= 10 * 1024 * 1024, true, 'Download must stay within the integration byte limit');
    assert.equal(createHash('sha256').update(bytes).digest('hex') === downloadHash, true,
      'Synthetic fixture hash must match without printing private bytes');
  });

  it('creates a pending consent transaction without opening consent and limits polling to its owner', async () => {
    const returnUri = required('GAIA_GOOGLE_ACCEPTANCE_RETURN_URI');

    const response = await api('google/oauth/start', ownerToken, 200, {
      method: 'POST',
      body: JSON.stringify({ capabilities: ['gmail.read'], providerAccountId: gmailAccount, redirectUri: returnUri }),
    });
    const start = await json<{ txnId: string; url: string }>(response);

    assert.equal(typeof start.txnId === 'string' && /^[a-zA-Z0-9_-]+$/.test(start.txnId), true, 'Expected a transaction ID');
    assert.equal(new URL(start.url).origin, 'https://accounts.google.com');

    const transaction = await json<{ status: string }>(await api(`google/oauth/transactions/${start.txnId}`, ownerToken));

    assert.equal(transaction.status, 'pending');

    await api(`google/oauth/transactions/${start.txnId}`, otherToken, 404);
    // The unopened consent transaction expires normally; no Google token exchange or account change occurs.
  });

  async function api(
    resource: string,
    token?: string,
    expectedStatus = 200,
    options: RequestInit = {}
  ): Promise<Response> {
    await reserve('google-workspace', 0, 'authenticated-http-contract');

    let response: Response;

    try {
      response = await fetch(new URL(`integrations/${resource}`, baseUrl), {
        ...options, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
    } catch {
      throw new Error('Google Workspace acceptance HTTP transport failed; response content suppressed');
    }

    assert.equal(response.status, expectedStatus, 'Google Workspace acceptance HTTP status mismatch');

    return response;
  }
});

function required(name: string): string {
  const value = process.env[name];

  assert(value, `Set ${name} explicitly for opt-in Google Workspace acceptance`);

  return value;
}

async function json<T>(response: Response): Promise<T> {
  try { return await response.json() as T; }
  catch { throw new Error('Google Workspace acceptance response was not valid JSON; content suppressed'); }
}
