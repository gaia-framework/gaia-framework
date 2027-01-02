import 'reflect-metadata';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { Container } from 'inversify';
import sinon from 'sinon';
import { createConfigService } from '../../../../src/config/config.js';
import { resolveGaiaPromptTemplates } from '../../../../src/core/infrastructure/prompts/GaiaPromptTemplateLoader.js';
import Types from '../../../../src/core/infrastructure/di/types.js';
import { GaiaBackendBuilder } from '../../../../src/infrastructure/builders/GaiaBackendBuilder.js';
import { registerCode } from '../../../../src/infrastructure/code/registerCode.js';
import {
  clearActiveRuntimeContext,
  getActiveRuntimeContext,
  setActiveRuntimeContext,
} from '../../../../src/infrastructure/runtime/runtimeContext.js';
import AuthTypes from '../../../../src/modules/auth/infrastructure/di/types.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import UserTypes from '../../../../src/modules/user/infrastructure/di/types.js';
import { managedSession } from '../fixtures/ManagedSession.js';

export async function deviceHost() {
  const identity = { owner: 'alice', active: true, revoked: false, expired: false, authenticatedAt: new Date() };
  const mocks = sinon.createSandbox();
  let previous: ReturnType<typeof getActiveRuntimeContext> | undefined;
  try {
    previous = getActiveRuntimeContext();
  } catch {
    // The unit suite can run before global runtime initialization.
  }
  const container = new Container();
  const configService = createConfigService({ nodeEnv: 'test', objectStorage: { enabled: false } });
  container.bind(Types.ConfigService).toConstantValue(configService);
  // Clients query the speech catalog at startup even with speech disabled.
  for (const service of [Types.VoiceModelCatalogService, Types.SpeechProviderFactory,
    Types.VoiceService, Types.SpeechAppService, Types.SpeechAudioInspector]) {
    container.bind(service).toConstantValue({});
  }
  container.bind(Types.ToolRegistry).toConstantValue({ getApprovalPolicyForFunction: () => undefined });
  container.bind(Types.ModelService).toConstantValue({
    getModelInfo: () => Promise.resolve({ supportsReasoning: true, supportedReasoningEfforts: ['low', 'high'] }),
  });
  container.bind(UserTypes.UserService).toConstantValue({
    findByUserId: () => Promise.resolve({ status: identity.active ? 'active' : 'disabled', type: 'user', role: 'user' }),
  });
  container.bind(AuthTypes.AuthorizationSessionService).toConstantValue({
    getCurrent: () => Promise.resolve(identity.revoked || identity.expired ? null : { assuranceLevel: 'baseline' }),
    getDeviceOrigin: () => Promise.resolve(identity.revoked ? null : { assuranceLevel: 'baseline' }),
  });
  container.bind(Types.AuthMiddleware).toConstantValue({
    authenticateHumanSession(req: express.Request, res: express.Response, next: express.NextFunction) {
      if (identity.revoked || identity.expired || req.headers.authorization !== 'Bearer fixture-assistant') {
        return res.status(401).end();
      }
      Object.assign(req, { userId: identity.owner, sessionId: 'login', role: 'user',
        sessionLevel: 'baseline', authenticatedAt: identity.authenticatedAt });
      next();
    },
  });
  setActiveRuntimeContext({
    container,
    configService,
    promptTemplates: resolveGaiaPromptTemplates(),
  });
  const { dir, row } = managedSession();
  const path = join(dir, 'settings.json');
  const image = 'test@sha256:' + 'a'.repeat(64);
  const grant = { id: row.targetId, name: 'Calendar', users: [row.owner], branch: 'main', source: dir, test: 'true' };
  const config = {
    enabled: true, directory: dir, model: row.model, image,
    targets: [grant, { ...grant, id: 'second', name: 'Additional' }],
    access: { deploymentId: 'fixture', roles: ['user'], maxApprovalAgeSeconds: 900 },
    accessRenewalSeconds: 28800, trustedDevices: { enabled: true, allowUntilRemoved: true },
  };
  const save = () => writeFileSync(path, JSON.stringify(config));
  save();
  const builder = new GaiaBackendBuilder();
  const register = mocks.stub(builder, 'registerRouter').returnsThis();
  const { host } = await registerCode(builder, path);
  const app = express();
  app.disable('x-powered-by');
  const [base, router] = register.firstCall.args;
  app.use('/api/v1' + base, router);
  row.policy = digest(JSON.stringify([row.model, image, grant]));
  row.state = 'review';
  row.title = 'Check calendar defaults';
  row.history.push({ prompt: 'Review the calendar' });
  host.journal.save(row);
  return { app, config, save, host, identity, row, close() {
    mocks.restore();
    host.journal.close();
    if (previous) setActiveRuntimeContext(previous);
    else clearActiveRuntimeContext();
    rmSync(dir, { recursive: true, force: true });
  } };
}
