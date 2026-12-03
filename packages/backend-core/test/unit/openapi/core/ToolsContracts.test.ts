import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createDocument } from 'zod-openapi';
import { ToolsController } from '../../../../src/core/infrastructure/api/v1/controllers/tools/ToolsController.js';
import { ToolsRouter } from '../../../../src/core/infrastructure/api/v1/routers/tools/ToolsRouter.js';
import { ToolsResponseSchema } from '../../../../src/core/infrastructure/api/v1/routers/tools/ToolsRouter.openapi.js';
import { ToolRegistry } from '../../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { conversationRecallToolSchemas } from '../../../../src/core/infrastructure/ai/tools/implementations/conversation-recall/schemas.js';
import { workspaceToolSchemas } from '../../../../src/core/infrastructure/ai/tools/implementations/workspace/schemas.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';

describe('Tool catalog HTTP contracts', () => {
  it('accepts serialized built-in schemas with string bounds and parameterless provider tools', async () => {
    const sandbox = sinon.createSandbox();
    try {
      const registry = sandbox.createStubInstance(ToolRegistry);
      registry.getAllSupportedTools.returns([
        {
          id: 'recall',
          description: 'Conversation recall',
          provider: 'gaia-framework',
          functions: Object.values(conversationRecallToolSchemas),
        },
        {
          id: 'workspace',
          description: 'Workspace operations',
          provider: 'gaia-framework',
          functions: Object.values(workspaceToolSchemas),
        },
      ]);
      const controller = new ToolsController(sandbox.createStubInstance(WinstonLoggerService), registry);
      const app = express().use('/tools', new ToolsRouter(controller).router);
      const response = await request(app).get('/tools').expect(200);
      const document = createDocument({
        openapi: '3.1.1',
        info: { title: 'Tool catalog test', version: 'test' },
        components: { schemas: { Tools: ToolsResponseSchema } },
      });
      const ajv = new Ajv2020({ strict: false, allErrors: true });
      ajv.addSchema(document, 'catalog');
      const validate = ajv.getSchema('catalog#/components/schemas/Tools');
      assert(validate);
      assert(validate(response.body), JSON.stringify(validate.errors));
      assert.equal(response.body.totalResults, 3);
      assert.equal(response.body.tools[0].functions[0].parameters.properties.query.minLength, 1);
      assert.equal(response.body.tools[0].functions[0].parameters.properties.query.maxLength, 512);
      assert.deepEqual(response.body.tools[2].functions[0].parameters, {});
    } finally {
      sandbox.restore();
    }
  });
});
