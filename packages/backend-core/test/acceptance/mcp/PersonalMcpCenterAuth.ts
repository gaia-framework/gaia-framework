/**
 * Run against CenterMCP/CenterAuth (verified at db6130e), with BASE_URL set to its loopback origin.
 * After building backend-core and the SDKs, set CENTERAUTH_PORT and run this file with node --import tsx.
 * GAIA uses a disposable SQLite database and independent browser sessions. Provider accounts are the public demo fixtures.
 */
import assert from 'node:assert/strict';
import { centerAuthDemoPassword } from './centerAuthDemoPassword.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IntegrationsClient } from '@gaia-framework/core-sdk';
import { fixtureEnvironment } from '../../integration/videos/support/VideoBackendFixture.ts';
import { seedSubagentFixtureUsers } from '../../integration/subagents/support/backend/SubagentFixtureUsers.ts';
import type { Knex } from 'knex';
import type { ConfigService } from '@gaia-framework/config';
import type { ToolRegistry } from '../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';

const endpoint = process.env.CENTERAUTH_ORIGIN || `http://127.0.0.1:${process.env.CENTERAUTH_PORT}`;
const providerUrl = new URL(endpoint);
assert(['http:', 'https:'].includes(providerUrl.protocol) && !providerUrl.username && !providerUrl.password &&
  providerUrl.pathname === '/' && !providerUrl.search && !providerUrl.hash, 'Supply the origin of the disposable CenterAuth fixture.');
const issuer = providerUrl.origin;
const socket = createServer();
await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
const address = socket.address();
assert(address && typeof address !== 'string');
await new Promise<void>(resolve => socket.close(() => resolve()));
const base = `http://127.0.0.1:${address.port}`;
const directory = await mkdtemp(join(tmpdir(), 'gaia-personal-mcp-'));
const template = await readFile(new URL('../../../../../apps/backend/config.yaml', import.meta.url), 'utf8');
const config = fixtureEnvironment(template, directory, base);
await writeFile(join(directory, 'config.yaml'), template);
const userMode = process.env.MCP_USER_SERVER_MODE || 'approved-origins';
Object.assign(process.env, config, { MCP_USER_SERVER_MODE: userMode, MCP_USER_SERVERS_ENABLED: 'true',
  MCP_USER_SERVER_ORIGINS: userMode === 'any-public-https' ? '' : 'https://example.org,https://learn.microsoft.com', MCP_PRIVATE_ORIGINS: issuer, MCP_ENABLED: 'true', MCP_ENABLE_REMOTE: 'true', MCP_TOOL_ENABLED: 'true',
  INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('hex') });

const compiled = (path: string) => import(new URL(`../../../build/src/${path}.js`, import.meta.url).href);
const { createGaiaBackend }: typeof import('../../../src/index.js') = await compiled('index');
const { getActiveContainer }: typeof import('../../../src/infrastructure/runtime/runtimeContext.js') = await compiled('infrastructure/runtime/runtimeContext');
const { videoFixtureLLM } = await import('../../integration/videos/support/VideoFixtureProvider.ts');
const backend = createGaiaBackend().addLLMProviderFactory(videoFixtureLLM('unused-by-seed-model')).addMcpServers({
  replaceDefaults: true, servers: {
    ...(process.env.MCP_TEST_LEARN === 'true' ? { learn: { type: 'http' as const, enabled: true, url: 'https://learn.microsoft.com/api/mcp' } } : {}),
    profiles: { type: 'http', enabled: true, url: issuer + '/mcp',
    authorization: { mode: 'user-oauth', issuer, scope: 'profile:read', redirectUri: base + '/integrations' } } },
});
const sessions: Headers[] = [];
let logouts: PromiseSettledResult<void>[];

async function signIn(email: string, password: string) {
  const response = await fetch(base + '/api/v1/auth/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web', origin: base }, body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 200, 'GAIA email login');
  const login = await response.json();
  assert(login && typeof login === 'object' && 'csrfToken' in login && typeof login.csrfToken === 'string');
  const { csrfToken } = login;
  const headers = new Headers({ cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
    origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json' });
  sessions.push(headers);
  return new IntegrationsClient({ async request(path, init) {
    const result = await fetch(base + '/api/v1' + path, { ...init, headers });
    if (result.ok) assert.equal(result.headers.get('cache-control'), 'no-store');
    return result;
  } });
}

async function providerConsent(authorizationUrl: string, name: 'alice' | 'bob') {
  const url = new URL(authorizationUrl);
  assert.equal(url.origin, issuer);
  const form = await fetch(url, { redirect: 'error' });
  const html = await form.text();
  const flow = html.match(/name="flow" value="([A-Za-z0-9_-]+)"/)?.[1];
  assert(flow, 'CenterAuth consent form');
  const submit = await fetch(url.origin + '/oauth/authorize', { method: 'POST', redirect: 'manual',
    headers: { cookie: form.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), origin: issuer },
    body: new URLSearchParams({ flow, email: name + '@example.com', password: centerAuthDemoPassword(html, name), action: 'allow' }) });
  assert([302, 303].includes(submit.status), 'CenterAuth accepted consent');
  const redirect = new URL(submit.headers.get('location')!);
  assert.equal(redirect.origin + redirect.pathname, base + '/integrations');
  return { state: redirect.searchParams.get('state')!, code: redirect.searchParams.get('code')!, issuer: redirect.searchParams.get('iss')! };
}

try {
  await backend.start();
  const container = getActiveContainer();
  const settings = container.get<ConfigService>(Symbol.for('ConfigService'));
  assert.equal(settings.getString('mcp.executionMode'), process.env.MCP_EXECUTION_MODE || 'in-process');
  if (process.env.MCP_EXECUTION_MODE === 'gateway') assert.equal(settings.getString('mcp.gateway.url'), process.env.MCP_GATEWAY_URL);
  const users = ['alice', 'bob'].map(name => ({ id: randomUUID(), email: name + '@example.test', password: randomBytes(24).toString('hex') }));
  await seedSubagentFixtureUsers(users, container.get(Symbol.for('UserRepository')), container.get(Symbol.for('AllowedUserRepository')));
  const [alice, bob] = await Promise.all(users.map(user => signIn(user.email, user.password)));
  const registry = container.get<ToolRegistry>(Symbol.for('ToolRegistry'));
  if (process.env.MCP_TEST_BROWSER_PATH) {
    const { checkMcpBrowser } = await import('./PersonalMcpBrowser.ts');
    await checkMcpBrowser(base, sessions[0].get('cookie')!, process.env.MCP_TEST_BROWSER_PATH, issuer, userMode === 'any-public-https');
  }
  const endpoint = { label: 'Documentation', url: 'https://learn.microsoft.com/api/mcp', tools: ['microsoft_docs_search'] };
  await assert.rejects(alice.saveMcpEndpoint({ ...endpoint, url: issuer + '/mcp' }));
  await assert.rejects(alice.saveMcpEndpoint({ ...endpoint, url: 'https://learn.microsoft.com/' + 'é'.repeat(500) }), { status: 400 });
  const policy = await alice.listMcpEndpoints();
  assert.equal(policy.mode, userMode);
  if (userMode === 'any-public-https') assert.deepEqual(policy.origins, []);
  await assert.rejects(alice.saveMcpEndpoint({ ...endpoint, url: 'https://127.0.0.1/mcp' }));
  const syntheticToken = randomBytes(24).toString('hex');
  const { id } = await alice.saveMcpEndpoint({ ...endpoint, token: syntheticToken });
  const database = container.get<Knex>(Symbol.for('KnexClient'));
  const customGrant = database('oauth_tokens').where({ userId: users[0].id, provider: 'mcp-user-server', providerAccountId: id });
  const saved = await customGrant.clone().first();
  assert(saved.accessToken && !JSON.stringify(saved).includes(syntheticToken), 'Custom credential encrypted at rest');
  assert(!JSON.stringify(await alice.listMcpEndpoints()).includes(syntheticToken));
  await alice.saveMcpEndpoint(endpoint);
  assert.equal((await customGrant.clone().first()).accessToken, null, 'Saving without a token clears the prior grant');
  assert((await alice.listMcpEndpoints()).servers.some(item => item.id === id));
  assert.equal((await bob.listMcpEndpoints()).servers.length, 0);
  const custom = registry.findToolForFunction('user_mcp_call_tool');
  assert(custom, 'Custom endpoint execution registered');
  await assert.rejects(custom.handle('user_mcp_list_tools', { id }, users[1].id));
  await assert.rejects(custom.handle('user_mcp_call_tool', { id, name: 'unlisted', arguments: {} }, users[0].id));
  if (process.env.MCP_TEST_LEARN === 'true') {
    const sharedName = 'mcp_learn__microsoft_docs_search';
    const shared = registry.findToolForFunction(sharedName);
    assert(shared, 'Shared Microsoft Learn tool discovered');
    const docs = await shared.handle(sharedName, { query: 'Azure Functions' }, users[1].id);
    assert(String(docs).includes('learn.microsoft.com'), 'Shared Microsoft Learn search returned documentation');
    const tools = await custom.handle('user_mcp_list_tools', { id }, users[0].id);
    assert.deepEqual(tools.tools.map((entry: { name: string }) => entry.name), endpoint.tools);
    let admitted = false;
    const hit = await custom.handle('user_mcp_call_tool', { id, name: endpoint.tools[0], arguments: { query: 'Azure Functions' } },
      users[0].id, undefined, { userId: users[0].id, authorizeDispatch: async () => { admitted = true; } });
    assert(admitted, 'Personal MCP rechecked dispatch authority');
    assert(!hit.isError && JSON.stringify(hit.content).includes('learn.microsoft.com'));
    console.log('Microsoft Learn returned a live search result through the personal endpoint.');
  }
  await alice.removeMcpEndpoint(id);
  assert.equal((await alice.listMcpEndpoints()).servers.length, 0);
  const listing = 'personal_mcp_list_profiles';
  const invocation = 'personal_mcp_call_profiles';
  const tool = registry.findToolForFunction(invocation);
  assert(tool, 'GAIA registered the personal MCP functions');
  assert.deepEqual((await alice.listPersonalMcpServers()).servers, [{ id: 'profiles', connected: false }]);
  const start = await alice.startPersonalMcpConnection('profiles');
  const result = await providerConsent(start.authorizationUrl, 'alice');
  assert.equal(result.state, start.state);
  await assert.rejects(bob.completePersonalMcpConnection('profiles', result));
  await alice.completePersonalMcpConnection('profiles', result);
  await assert.rejects(alice.completePersonalMcpConnection('profiles', result));
  assert.equal(await registry.isAvailableForUser(listing, users[1].id), false);
  await assert.rejects(tool.handle(invocation, { name: 'get_my_profile', arguments: {} }, users[1].id));
  const second = await bob.startPersonalMcpConnection('profiles');
  await bob.completePersonalMcpConnection('profiles', await providerConsent(second.authorizationUrl, 'bob'));

  async function profile(index: number) {
    const user = users[index];
    assert.equal(await registry.isAvailableForUser(invocation, user.id), true);
    const page = await tool!.handle(listing, {}, user.id);
    assert(page.tools.some((entry: { name: string }) => entry.name === 'get_my_profile'));
    const own = await tool!.handle(invocation, { name: 'get_my_profile', arguments: {} }, user.id);
    const expected = index === 0 ? 'alice@example.com' : 'bob@example.com';
    const other = index === 0 ? 'bob@example.com' : 'alice@example.com';
    assert(JSON.stringify(own).includes(expected) && !JSON.stringify(own).includes(other));
  }
  await Promise.all([profile(0), profile(1)]);
  // Force GAIA's next access through the provider's real refresh endpoint.
  const aliceGrant = database('oauth_tokens').where({ userId: users[0].id, provider: 'mcp' });
  const before = await aliceGrant.clone().first();
  assert(before.refreshToken && before.accessToken);
  await aliceGrant.clone().update({ expiresAt: new Date(Date.now() - 1_000) });
  await profile(0);
  const after = await aliceGrant.clone().first();
  assert(after.credentialVersion > before.credentialVersion && after.refreshToken !== before.refreshToken, 'Rotated personal grant');
  await alice.disconnectPersonalMcpServer('profiles');
  assert.equal(await registry.isAvailableForUser(invocation, users[0].id), false);
  await assert.rejects(tool.handle(invocation, { name: 'get_my_profile', arguments: {} }, users[0].id));
  await profile(1);
  await bob.disconnectPersonalMcpServer('profiles');
  console.log('Two authenticated GAIA users completed PKCE, listed tools and read distinct CenterAuth profiles. Disconnect was isolated.');
} finally {
  try {
    logouts = await Promise.allSettled(sessions.map(async headers => {
      const logout = await fetch(base + '/api/v1/auth/logout', { method: 'POST', headers, body: '{}' });
      assert(logout.ok, 'GAIA fixture logout');
    }));
  } finally {
    await backend.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
}

// Preserve the original verification error when logout also fails.
for (const result of logouts) {
  if (result.status === 'rejected') throw result.reason;
}
