import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inventorySdkHttpCalls, inventorySdkSource } from '../../../support/openapi/sdkCallerInventory.js';

function inventory(source: string) {
  const directory = mkdtempSync(join(process.env.GAIA_OPENAPI_INVENTORY_FIXTURE_ROOT ?? tmpdir(), 'gaia-sdk-inventory-'));
  writeFileSync(join(directory, 'FixtureClient.ts'), source);
  try { return inventorySdkHttpCalls(directory).map(({ method, path }) => ({ method, path })); }
  finally { console.log(JSON.stringify({ kind: 'sdk-inventory-fixture', directory, retained: true })); }
}

const query = "private query(options: unknown) { const params = new URLSearchParams(); const query = params.toString(); return query ? `?${query}` : ''; }";
const json = "private json(body: unknown) { return { method: 'POST', body: JSON.stringify(body) }; }";

describe('SDK HTTP caller inventory transparent class helpers', () => {
  it('inventories the actual ComputersClient list and workspaces query suffix shapes', () => {
    assert.deepEqual(inventory(['class FixtureClient {', query,
      "list(options: unknown) { return this.request(`/computers${this.query(options)}`, {method: 'GET'}); }",
      "workspaces(id: string, options: unknown) { return this.request(`/computers/${encodeURIComponent(id)}/workspaces${this.query(options)}`, {method: 'GET'}); }",
      '}'].join('\n')), [
      { method: 'get', path: '/computers' }, { method: 'get', path: '/computers/{}/workspaces' },
    ]);
  });

  it('reads the actual own JSON helper static method for create and operate', () => {
    assert.deepEqual(inventory(['class FixtureClient {', json,
      "create(input: unknown) { return this.request('/computers', this.json(input)); }",
      "operate(id: string, input: unknown) { return this.request(`/computers/${id}/operations`, this.json(input)); }",
      '}'].join('\n')), [
      { method: 'post', path: '/computers' }, { method: 'post', path: '/computers/{}/operations' },
    ]);
  });

  it('observes the helper actual method rather than assigning POST by helper name', () => {
    assert.deepEqual(inventory(`class FixtureClient {
      private json(body: unknown) { return {method: 'PATCH', body}; }
      update(body: unknown) { return this.request('/computers', this.json(body)); }
    }`), [{method: 'patch', path: '/computers'}]);
  });

  it('refuses an unknown own query helper instead of dropping its interpolation', () => {
    assert.throws(() => inventory("class FixtureClient { list(x: unknown) { return this.request(`/computers${this.query(x)}`, {method:'GET'}); } }"), /Unsupported SDK URL interpolation/);
  });

  it('refuses own query helpers that can return a path segment', () => {
    assert.throws(() => inventory("class FixtureClient { private query(x: boolean) { return x ? '/hidden' : ''; } list(x: boolean) { return this.request(`/computers${this.query(x)}`, {method:'GET'}); } }"), /Unsupported SDK URL interpolation/);
  });

  it('refuses an early path return even when the final query return looks safe', () => {
    assert.throws(() => inventory("class FixtureClient { private query(x: boolean) { if(x) return '/hidden'; return ''; } list(x: boolean) { return this.request(`/computers${this.query(x)}`, {method:'GET'}); } }"), /Unsupported SDK URL interpolation/);
  });

  it('does not accept arbitrary external helper receivers as proven own query suffixes', () => {
    assert.throws(() => inventory("class FixtureClient { list(x: unknown) { return this.request(`/computers${other.query(x)}`, {method:'GET'}); } }"), /Unsupported SDK URL interpolation/);
  });

  it('refuses a dynamic own JSON method or multiple method returns', () => {
    for (const body of ["return {method: value};", "if(value) return {method:'POST'}; return {method:'DELETE'};"]) {
      assert.throws(() => inventory(`class FixtureClient { private json(value: unknown) { ${body} } create(value: unknown) { return this.request('/computers', this.json(value)); } }`), /Unsupported SDK request method/);
    }
  });

  it('preserves explicit query strings and existing bare JSON helpers', () => {
    assert.deepEqual(inventory("class FixtureClient { read() { return this.getJson('/computers?limit=1'); } create(body: unknown) { return this.request('/computers', json('POST', body)); } }"), [
      {method:'get',path:'/computers'}, {method:'post',path:'/computers'},
    ]);
  });
});

describe('SDK HTTP caller inventory strict helper boundaries', () => {
  const queryBodies = [
    "query() { function nested() { return ''; } }",
    "query(x: boolean) { if (x) return ''; }",
    "async query() { return ''; }",
    "*query() { return ''; }",
    "static query() { return ''; }",
    "query() { return ''; } query = other;",
    "query() { return ''; } ['query']() { return '/hidden'; }",
  ];
  for (const body of queryBodies) {
    it(`refuses unproven query helper: ${body}`, () => {
      assert.throws(() => inventory('class FixtureClient { ' + body +
        " list() { return this.request(`/computers${this.query()}`, {method:'GET'}); } }"),
      /Unsupported SDK URL interpolation/);
    });
  }

  const jsonBodies = [
    "json() { function nested() { return {method:'POST'}; } }",
    "json(x: boolean) { if (x) return {method:'POST'}; }",
    "async json() { return {method:'POST'}; }",
    "*json() { return {method:'POST'}; }",
    "json() { return {method:'POST', ...other}; }",
    "json() { return {...other, method:'POST'}; }",
    "json() { return {method:'POST', method:'DELETE'}; }",
    "json() { return {method:'POST', 'method':'DELETE'}; }",
    "json() { return {method:'POST', ['method']:'DELETE'}; }",
    "json() { return {method:'POST', get method() { return 'DELETE'; }}; }",
    "json() { return {method:'POST', method}; }",
  ];
  for (const body of jsonBodies) {
    it(`refuses ambiguous JSON helper: ${body}`, () => {
      assert.throws(() => inventory('class FixtureClient { ' + body +
        " create() { return this.request('/computers', this.json()); } }"),
      /Unsupported SDK request method/);
    });
  }

  it('ignores nested local returns when a single direct final return proves the suffix', () => {
    assert.deepEqual(inventory("class FixtureClient { query() { function nested() { return '/unrelated'; } return ''; } list() { return this.request(`/computers${this.query()}`, {method:'GET'}); } }"), [{method:'get',path:'/computers'}]);
  });

  it('accepts one quoted method property with ordinary property assignments', () => {
    assert.deepEqual(inventory("class FixtureClient { json(body: unknown) { return {'method':'POST', body:JSON.stringify(body)}; } create(body: unknown) { return this.request('/computers', this.json(body)); } }"), [{method:'post',path:'/computers'}]);
  });
});

describe('Workspace SDK HTTP caller inventory', () => {
  it('audits provider-prefixed literal call sites and their actual methods', () => {
    const calls = inventorySdkSource(`class Client {
      google() { return this.googleRequest('/accounts'); }
      microsoft() { return this.workspaceRequest('microsoft', '/oauth/start', 'POST', {}); }
      calendar(provider, id) { return this.workspaceRequest(provider, \`/accounts/\${encodeURIComponent(id)}/default-calendar\`, 'PUT', {}); }
    }`);

    assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
      ['get', '/integrations/google/accounts'], ['post', '/integrations/microsoft/oauth/start'],
      ['put', '/integrations/{}/accounts/{}/default-calendar'],
    ]);
  });

  it('skips only the transparent parameterized wrapper while retaining literal callers', () => {
    const calls = inventorySdkSource(`class Client {
      account() { return this.workspaceRequest('google', '/accounts'); }
      workspaceRequest(provider, path, method) { return this.transport.request(\`/integrations/\${provider}\${path}\`, { method }); }
    }`);

    assert.deepEqual(calls.map(({ method, path }) => [method, path]), [['get', '/integrations/google/accounts']]);
  });

  it('uses an explicit read method and otherwise treats reads as GET', () => {
    const calls = inventorySdkSource(`class Client {
      list() { return this.read('/tasks', 'GET', undefined, options); }
      resume(id) { return this.read(\`/tasks/\${encodeURIComponent(id)}/resume\`, 'POST', undefined, options); }
      session(id) { return this.read(\`/voice/sessions/\${encodeURIComponent(id)}\`, options); }
    }`);

    assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
      ['get', '/tasks'], ['post', '/tasks/{}/resume'], ['get', '/voice/sessions/{}'],
    ]);
  });

  it('keeps unsupported interpolation and dynamic methods fail-closed', () => {
    assert.throws(() => inventorySdkSource('class Client { call() { return this.googleRequest(`/accounts${unknown}`); } }'),
      /Unsupported SDK URL interpolation/
    );
    assert.throws(() => inventorySdkSource('class Client { call() { return this.workspaceRequest("google", "/accounts", method); } }'),
      /Unsupported SDK workspace request method/
    );
    assert.throws(() => inventorySdkSource('class Client { other(provider, path) { return this.transport.request(`/integrations/${provider}${path}`, {}); } }'),
      /Unsupported SDK URL interpolation/
    );
  });
});
