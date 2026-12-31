import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import express from 'express';
import { Container } from 'inversify';
import sinon from 'sinon';
import request from 'supertest';
import { createConfigService } from '../../../../src/config/config.js';
import { resolveGaiaPromptTemplates } from '../../../../src/core/infrastructure/prompts/GaiaPromptTemplateLoader.js';
import Types from '../../../../src/core/infrastructure/di/types.js';
import { GaiaBackendBuilder } from '../../../../src/infrastructure/builders/GaiaBackendBuilder.js';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { createCodeTasksHttpDocument } from '../../../../src/infrastructure/code/openapi/CodeTasks.openapi.js';
import { registerCode } from '../../../../src/infrastructure/code/registerCode.js';
import {
  clearActiveRuntimeContext,
  getActiveRuntimeContext,
  setActiveRuntimeContext,
} from '../../../../src/infrastructure/runtime/runtimeContext.js';
import AuthTypes from '../../../../src/modules/auth/infrastructure/di/types.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { Repository } from '../../../../src/modules/code/infrastructure/repository/Repository.js';
import UserTypes from '../../../../src/modules/user/infrastructure/di/types.js';
import { managedSession } from '../fixtures/ManagedSession.js';

function installIdentity() {
  let previous: ReturnType<typeof getActiveRuntimeContext> | undefined;
  try {
    previous = getActiveRuntimeContext();
  } catch {
    // The unit suite can run before global runtime initialization.
  }
  const container = new Container();
  container.bind(Types.ToolRegistry).toConstantValue({ getApprovalPolicyForFunction: () => undefined });
  container.bind(Types.ModelService).toConstantValue({
    getModelInfo: async () => ({ supportsReasoning: true, supportedReasoningEfforts: ['low', 'high'] }),
  });
  container.bind(UserTypes.UserService).toConstantValue({
    findByUserId: async () => ({ status: 'active', type: 'user', role: 'user' }),
  });
  container.bind(AuthTypes.AuthorizationSessionService).toConstantValue({
    getCurrent: async () => ({ assuranceLevel: 'baseline' }),
  });
  setActiveRuntimeContext({
    container,
    configService: createConfigService({ nodeEnv: 'test', objectStorage: { enabled: false } }),
    promptTemplates: resolveGaiaPromptTemplates(),
  });
  return () => previous ? setActiveRuntimeContext(previous) : clearActiveRuntimeContext();
}

describe('Code checkout read authorization', function () {
  this.timeout(20000);

  const mocks = sinon.createSandbox();
  let session: ReturnType<typeof managedSession>;
  let restoreIdentity: () => void;
  let host: CodeHost;
  let app: express.Express;
  let token: string;
  let repo: Repository;
  const prefix = '/code/sessions/sample/';
  const review = { revision: 'a', base: 'b', diff: 'private change', files: [], checks: [], truncated: false };

  beforeEach(async () => {
    restoreIdentity = installIdentity();
    session = managedSession();
    const { dir, row } = session;
    const path = join(dir, 'settings.json');
    const image = 'test@sha256:' + 'a'.repeat(64);
    const grant = {
      id: row.targetId, name: 'Example', users: [row.owner], branch: 'main',
      source: dir, test: 'true', interactive: true, browser: { workspace: true },
    };
    writeFileSync(path, JSON.stringify({ enabled: true, directory: dir, model: row.model, image, targets: [grant] }));
    const builder = new GaiaBackendBuilder();
    const register = mocks.stub(builder, 'registerRouter').returnsThis();
    ({ host } = await registerCode(builder, path));
    app = express();
    const [base, router] = register.firstCall.args;
    app.use(base, router);
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    row.state = 'review';
    row.review = review;
    host.journal.save(row);
    const authority = digest(JSON.stringify([row.owner, 0, 'user', [grant], host.models(), CodeHost.policy(host.config())]));
    token = host.journal.issue(row.owner, 'access', authority, 'login').token;
    const checkout = host.repository(row);
    assert.ok(checkout instanceof Repository);
    repo = checkout;
    mocks.stub(host, 'repository').returns(repo);
  });

  afterEach(() => {
    mocks.restore();
    host?.journal.close();
    if (session) rmSync(session.dir, { recursive: true, force: true });
    restoreIdentity();
  });

  it('describes the opt-in for creating a non-draft pull request', () => {
    const doc = createCodeTasksHttpDocument('test');
    const schema = doc.components?.schemas?.Action;
    assert.ok(schema && typeof schema === 'object' && 'properties' in schema);
    const option = schema.properties?.standard;
    assert.ok(option && typeof option === 'object' && 'type' in option);
    assert.equal(option.type, 'boolean');
    assert.equal(option.default, false);
  });

  it('matches paired HTTP responses to the generated task contract', async () => {
    execFileSync('git', ['init', '--quiet', '--template=', '-b', 'main'], { cwd: session.dir });
    const doc = createCodeTasksHttpDocument('test');
    const ajv = new Ajv2020({ strict: false });
    (addFormats as unknown as FormatsPlugin)(ajv);
    const routes = [
      '/capabilities',
      '/repositories',
      '/targets/{targetId}/branches',
      '/projects',
      '/sessions',
      '/sessions/{id}',
      '/sessions/{id}/events',
      '/sessions/{id}/side',
    ];
    for (const route of routes) {
      const response = doc.paths?.[route]?.get?.responses?.['200'];
      assert.ok(response && 'content' in response, route);
      const schema = response.content?.['application/json']?.schema;
      assert.ok(schema, route);
      const validate = ajv.compile({ ...schema, components: doc.components });
      const path = '/code' + route.replace('{id}', session.row.id).replace('{targetId}', session.row.targetId);
      const actual = await request(app).get(path).auth(token, { type: 'bearer' });
      assert.equal(actual.status, 200, route);
      assert.ok(validate(actual.body), route + ' ' + ajv.errorsText(validate.errors));
      if (route === '/capabilities' || route === '/repositories') {
        const body = actual.body;
        assert.ok(body && typeof body === 'object' && 'targets' in body && Array.isArray(body.targets));
        const target = body.targets[0];
        assert.equal(Object.hasOwn(target, 'autoApproveTools'), route === '/capabilities');
        const validateTarget = ajv.compile({
          components: doc.components,
          allOf: [{ $ref: '#/components/schemas/Target' }],
          unevaluatedProperties: false,
        });
        assert.ok(validateTarget({ ...target, githubAccess: 'contribute' }), ajv.errorsText(validateTarget.errors));
        assert.equal(validateTarget({ ...target, githubAccess: 'invalid' }), false);
      }
    }
  });

  it('returns an authorized review and rejects a changed task before returning the next diff', async () => {
    const change = mocks.stub(repo, 'scoped').resolves(review);
    const read = () => request(app).get(prefix + 'diff?scope=branch').auth(token, { type: 'bearer' });
    await read().expect(200, review);
    change.callsFake(async () => {
      host.journal.save(session.row);
      return review;
    });
    const response = await read().expect(409);
    assert.doesNotMatch(response.text, /private change/);
  });

  for (const path of [
    'diff?scope=branch',
    'diff?scope=range&from=a&to=b',
    'restore-preview?checkpoint=a',
    'tree',
    'tree?limit=1',
    'file?path=readme.md',
    'freshness',
  ]) {
    it('does not return ' + path + ' to a device revoked during the read', async () => {
      const revoke = async () => {
        host.journal.revoke(token);
        return review;
      };
      mocks.stub(repo, 'scoped').callsFake(revoke);
      mocks.stub(repo, 'range').callsFake(revoke);
      mocks.stub(repo, 'previewRestore').callsFake(revoke);
      mocks.stub(repo, 'entries').callsFake(async () => {
        await revoke();
        return [{ path: 'private change', mode: '100644', hash: 'a' }];
      });
      mocks.stub(repo, 'file').callsFake(async () => {
        await revoke();
        return { path: 'readme.md', content: 'private change', revision: 'a' };
      });
      mocks.stub(host, 'freshness').callsFake(async () => {
        await revoke();
        return { current: true, version: session.row.version };
      });
      const response = await request(app).get(prefix + path).auth(token, { type: 'bearer' }).expect(401);
      assert.doesNotMatch(response.text, /private change/);
    });
  }

  it('withholds local file names when a device is revoked during inspection', async () => {
    mocks.stub(host, 'inspectLocal').callsFake(async () => {
      host.journal.revoke(token);
      return { base: 'main', changed: 1, paths: ['private.txt'], check: true };
    });
    const response = await request(app)
      .get('/code/repositories/status?target=demo')
      .auth(token, { type: 'bearer' })
      .expect(401);
    assert.doesNotMatch(response.text, /private\.txt/);
  });

  it('rechecks device access after target discovery even with no browser open', async () => {
    mocks.stub(host.browsers, 'request').callsFake(async () => {
      host.journal.revoke(token);
      return {
        targets: [{ id: 'personal', kind: 'computer', label: 'private computer', hint: 'desktop' }],
        session: undefined,
      };
    });
    const response = await request(app).post(prefix + 'browser').auth(token, { type: 'bearer' }).send({ op: 'list' }).expect(401);
    assert.doesNotMatch(response.text, /private computer/);
  });
});
