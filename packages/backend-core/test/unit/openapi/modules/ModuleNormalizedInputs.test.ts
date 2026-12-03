import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { createRequest, createResponse } from 'node-mocks-http';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import type { z } from 'zod';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import {
  StartPasskeyEnrollmentRequestSchema,
  StartHostedPasskeyAccountAccessRequestSchema,
} from '../../../../src/modules/auth/infrastructure/api/v1/requests/AuthRequestSchemas.js';
import { AppleNativeLinkRequestSchema } from '../../../../src/modules/auth/infrastructure/api/v1/requests/AppleNativeLinkRequestSchema.js';
import { ExternalSessionExchangeRequestSchema } from '../../../../src/modules/auth/infrastructure/api/v1/requests/ExternalSessionExchangeRequestSchema.js';
import { UpdateProfileRequestSchema } from '../../../../src/modules/user/infrastructure/api/v1/requests/UpdateProfileRequestSchema.js';
import { UsersController } from '../../../../src/modules/user/infrastructure/api/v1/controllers/UsersController.js';
import { AdminController } from '../../../../src/modules/admin/infrastructure/api/v1/AdminController.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

describe('Normalized module input contracts', () => {
  const sandbox = sinon.createSandbox();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(createGaiaOpenApiDocument(), 'module-normalized');
  afterEach(() => sandbox.restore());

  function validator(path: string, method: 'post' | 'patch') {
    const pointer = `/api/v1${path}`.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(`module-normalized#/paths/${pointer}/${method}/requestBody/content/application~1json/schema`);
    assert(validate, `Missing request schema for ${method} ${path}`);
    return validate;
  }

  const trimmedInputs: Array<{ path: string; method: 'post' | 'patch'; live: z.ZodType; field: string; maximum: number; base: Record<string, unknown> }> = [
    { path: '/auth/passkeys/enrollment/start', method: 'post', live: StartPasskeyEnrollmentRequestSchema, field: 'nickname', maximum: 80, base: {} },
    { path: '/auth/passkeys/account-access/start', method: 'post', live: StartHostedPasskeyAccountAccessRequestSchema, field: 'nickname', maximum: 80, base: { actionToken: 'synthetic-action' } },
    { path: '/auth/apple/native-link/complete', method: 'post', live: AppleNativeLinkRequestSchema, field: 'name', maximum: 200, base: { linkToken: 'l'.repeat(32), idToken: 'synthetic-id', nonce: 'n'.repeat(32) } },
    { path: '/auth/external-session-exchanges', method: 'post', live: ExternalSessionExchangeRequestSchema, field: 'providerUserId', maximum: 256, base: { provider: 'discord' } },
    { path: '/users/me/profile', method: 'patch', live: UpdateProfileRequestSchema, field: 'name', maximum: 120, base: {} },
  ];
  for (const entry of trimmedInputs) {
    it(`matches the runtime trim and normalized bounds for ${entry.path}`, () => {
      const validate = validator(entry.path, entry.method);
      for (const value of ['', ' \t\n ', ' Name ', ` ${'N'.repeat(entry.maximum)} `, 'N'.repeat(entry.maximum + 1)]) {
        const body = { ...entry.base, [entry.field]: value };
        assert.equal(validate(body), entry.live.safeParse(body).success, JSON.stringify({ path: entry.path, value }));
      }
    });
  }

  it('matches the real administrator parsers for trimmed bot names and empty-allowed rejection reasons', async () => {
    const provisionBotService = sandbox.stub().resolves({});
    const rejectAccountAccessRecoveryRequest = sandbox.stub().resolves();
    const controller = new AdminController(
      { provisionBotService, rejectAccountAccessRecoveryRequest } as unknown as ConstructorParameters<typeof AdminController>[0],
      unused(),
      { evaluate: () => ({ satisfied: true }) } as unknown as ConstructorParameters<typeof AdminController>[2],
      unused(), unused(), unused(),
    );
    const validateName = validator('/admin/bot-services', 'post');
    for (const name of [' ', ' Bot ', ` ${'N'.repeat(80)} `, 'N'.repeat(81)]) {
      const body = { name };
      const response = createResponse();
      await controller.createBotService(createRequest<AuthenticatedRequest>({ userId: 'admin-1', body }), response);
      assert.equal(validateName(body), response.statusCode === 201, JSON.stringify(body));
      if (response.statusCode === 201) assert.equal(provisionBotService.lastCall.args[0], name.trim());
    }
    const validateReason = validator('/admin/recovery/access-requests/{id}/reject', 'post');
    for (const reason of ['', ' \t ', ` ${'R'.repeat(300)} `, 'R'.repeat(301)]) {
      const body = { reason };
      const response = createResponse();
      await controller.rejectAccountAccessRecoveryRequest(createRequest<AuthenticatedRequest>({ userId: 'admin-1', params: { id: 'request-1' }, body }), response);
      assert.equal(validateReason(body), response.statusCode === 200, JSON.stringify(body));
      if (response.statusCode === 200) assert.equal(rejectAccountAccessRecoveryRequest.lastCall.args[2], reason.trim());
    }
  });

  it('preserves the runtime email pattern and normalized maximum without rejecting padded addresses', async () => {
    const requestEmailChange = sandbox.stub().resolves({});
    const controller = new UsersController(unused(),
      { request: requestEmailChange } as unknown as ConstructorParameters<typeof UsersController>[1],
      unused(), unused(), unused(), unused(), unused(), unused(),
      { initializeRouteMetrics: () => undefined } as unknown as ConstructorParameters<typeof UsersController>[8],
      unused(), unused(), unused());
    const validate = validator('/users/me/account-email-change', 'post');
    for (const newEmail of [' alex@example.com ', '\tALex+tag@example.com\n', ' ', 'bad address@example.com', `${'e'.repeat(308)}@example.com`, `${'e'.repeat(309)}@example.com`]) {
      const body = { newEmail };
      const response = createResponse();
      await controller.requestAccountEmailChange(createRequest<AuthenticatedRequest>({ userId: 'user-1', sessionId: 'session-1', body }), response);
      assert.equal(validate(body), response.statusCode === 202, JSON.stringify(body));
      if (response.statusCode === 202) assert.equal(requestEmailChange.lastCall.args[0].newEmail, newEmail.trim());
    }
  });
});
