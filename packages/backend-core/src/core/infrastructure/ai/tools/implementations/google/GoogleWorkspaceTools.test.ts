import { personalContextScopes } from '../../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import { fileURLToPath } from 'node:url';
import { ConfigLoader, ConfigReader, ConfigService } from '@gaia-framework/config';
import { GmailTool, GoogleDriveTool } from './GoogleWorkspaceTools.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import { ToolRegistry } from '../../registry/ToolRegistry.js';
import { IntegrationsTool } from '../integrations/IntegrationsTool.js';
import { IntegrationToolService } from '../integrations/IntegrationToolService.js';
import type { GoogleIntegrationService } from '../../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';

describe('Google Workspace tool admission and contracts', () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let google: sinon.SinonStubbedInstance<GoogleIntegrationService>;
  let gmail: GmailTool;
  let drive: GoogleDriveTool;

  function stubMethod<K extends keyof GoogleIntegrationService>() {
    return sandbox.stub<Parameters<GoogleIntegrationService[K]>, ReturnType<GoogleIntegrationService[K]>>();
  }

  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    google = {
      availableCapabilities: stubMethod<'availableCapabilities'>().resolves(['gmail.read']),
      listAccounts: stubMethod<'listAccounts'>(),
      prepareSend: stubMethod<'prepareSend'>(),
      prepareRead: stubMethod<'prepareRead'>(),
      disconnect: stubMethod<'disconnect'>(),
      disconnectAll: stubMethod<'disconnectAll'>(),
      setDefault: stubMethod<'setDefault'>(),
      execute: stubMethod<'execute'>().resolves({ ok: true }),
    };
    gmail = new GmailTool(google, config);
    drive = new GoogleDriveTool(google, config);
  });
  afterEach(() => sandbox.restore());

  it('advertises stable attachment parts and the compatible legacy selector', () => {
    const schema = gmail.getSchemas().find(item => item.name === 'gmail_get_attachment');

    expect(schema?.parameters?.properties).to.have.property('partId')
      .that.includes({ type: 'string' });
    expect(schema?.parameters?.required).to.deep.equal(['messageId']);
    expect(schema?.description).to.include('partId').and.include('alternatively').and.include('attachmentId');
  });

  it('checks the owner capabilities for each advertised function independently', async () => {
    expect(await gmail.isAvailableForUser('gmail_search', 'owner')).to.equal(true);
    expect(await gmail.isAvailableForUser('gmail_send', 'owner')).to.equal(false);
    expect(await drive.isAvailableForUser('google_drive_search', 'owner')).to.equal(false);
    expect(await gmail.isAvailableForUser('unknown', 'owner')).to.equal(false);

    expect(google.availableCapabilities.args).to.deep.equal([['owner'], ['owner'], ['owner']]);
    google.availableCapabilities.resolves(['drive.read', 'gmail.send']);

    expect(await drive.isAvailableForUser('google_drive_read', 'another-owner')).to.equal(true);
    expect(await gmail.isAvailableForUser('gmail_send', 'another-owner')).to.equal(true);
  });

  it('shares one capability lookup across all nine Google functions in a catalog resolution', async () => {
    google.availableCapabilities.resolves(['gmail.read', 'gmail.send', 'drive.read']);
    const registry = new ToolRegistry(config,
      [gmail, drive],
      personalContextScopes);

    const available = await registry.resolveForUser('owner');

    expect(available.map(reference => reference.name)).to.deep.equal(registry.getAllSchemas().map(schema => schema.name));
    expect(available).to.have.length(9);
    sinon.assert.calledOnceWithExactly(google.availableCapabilities, 'owner');
  });

  it('takes a fresh capability snapshot for the next resolution after revocation', async () => {
    google.availableCapabilities.resolves(['gmail.read', 'gmail.send', 'drive.read']);
    const registry = new ToolRegistry(config,
      [gmail, drive],
      personalContextScopes);

    expect(await registry.resolveForUser('owner')).to.have.length(9);

    google.availableCapabilities.resolves([]);

    expect(await registry.resolveForUser('owner')).to.deep.equal([]);

    expect(google.availableCapabilities.args).to.deep.equal([['owner'], ['owner']]);
    expect(registry.getAllSchemas()).to.have.length(9);
  });

  it('isolates simultaneous catalog snapshots by owner and resolution', async () => {
    google.availableCapabilities.withArgs('owner').resolves(['gmail.read']);
    google.availableCapabilities.withArgs('another-owner').resolves(['drive.read']);
    const registry = new ToolRegistry(config,
      [gmail, drive],
      personalContextScopes);

    const [owner, anotherOwner, repeatedOwner] = await Promise.all([
      registry.resolveForUser('owner'),
      registry.resolveForUser('another-owner'),
      registry.resolveForUser('owner'),
    ]);

    expect(owner.map(reference => reference.name)).to.deep.equal([
      'gmail_search', 'gmail_read_message', 'gmail_read_thread', 'gmail_get_attachment',
    ]);
    expect(anotherOwner.map(reference => reference.name)).to.deep.equal(drive.getSchemas().map(schema => schema.name));
    expect(repeatedOwner).to.deep.equal(owner);
    expect(google.availableCapabilities.args).to.deep.equal([['owner'], ['another-owner'], ['owner']]);
  });

  it('rechecks invocation availability without reusing a catalog snapshot', async () => {
    google.availableCapabilities.resolves(['gmail.read', 'drive.read']);
    const registry = new ToolRegistry(config,
      [gmail, drive],
      personalContextScopes);

    expect(await registry.resolveForUser('owner')).to.have.length(8);

    google.availableCapabilities.resolves([]);

    expect(await registry.isAvailableForUser('gmail_search', 'owner')).to.equal(false);
    expect(await registry.isAvailableForUser('google_drive_read', 'owner')).to.equal(false);

    expect(google.availableCapabilities.args).to.deep.equal([['owner'], ['owner'], ['owner']]);
  });

  it('does not retain a failed capability snapshot for a later resolution', async () => {
    google.availableCapabilities.rejects(new Error('Lookup unavailable'));
    const registry = new ToolRegistry(config,
      [gmail, drive],
      personalContextScopes);

    try {
      await registry.resolveForUser('owner');

      expect.fail('A failed capability lookup must fail catalog resolution');
    } catch (error) {
      expect(error).to.be.instanceOf(Error).and.have.property('message', 'Lookup unavailable');
    }

    sinon.assert.calledOnce(google.availableCapabilities);

    google.availableCapabilities.resolves(['gmail.read']);

    expect(await registry.resolveForUser('owner')).to.have.length(4);

    sinon.assert.calledTwice(google.availableCapabilities);
  });

  it('disables both tools when the Google integration is not configured', () => {
    config.getOptionalBoolean.returns(false);

    expect(gmail.getEnabledOverride()).to.equal(false);
    expect(drive.getEnabledOverride()).to.equal(false);
    config.getOptionalBoolean.returns(true);

    expect(gmail.getEnabledOverride()).to.be.undefined;
  });

  function shippedConfig(
    googleEnabled = false,
    disabledCapability?: 'gmail' | 'google_drive',
    integrationsEnabled = false
  ): ConfigService {
    const path = fileURLToPath(new URL('../../../../../../../../../apps/backend/config.yaml', import.meta.url));
    const loaded = new ConfigLoader({
      env: { GOOGLE_INTEGRATION_ENABLED: String(googleEnabled), INTEGRATIONS_TOOL_ENABLED: String(integrationsEnabled) },
      inheritProcessEnv: false,
    }).loadYamlConfig(path);
    const reader = new ConfigReader(loaded);

    if (disabledCapability) {
      const capabilities = reader.get<Record<string, { enabled: boolean }>>('tools.capabilities');
      capabilities[disabledCapability].enabled = false;
    }

    return new ConfigService(reader);
  }

  function registryWithConfig(loadedConfig: ConfigService): ToolRegistry {
    return new ToolRegistry(loadedConfig,
      [
      new GmailTool(google, loadedConfig),
      new GoogleDriveTool(google, loadedConfig),
    ],
      personalContextScopes);
  }

  it('advertises Gmail and Drive from the shipped Google flag despite the global tool default', async () => {
    const loadedConfig = shippedConfig(true);
    const registry = registryWithConfig(loadedConfig);
    google.availableCapabilities.resolves(['gmail.read', 'gmail.send', 'drive.read']);

    expect(loadedConfig.getBoolean('tools.defaults.enabled')).to.equal(false);
    expect(registry.getAllSupportedTools().map(tool => tool.id)).to.deep.equal(['gmail', 'google_drive']);

    expect(await registry.resolveForUser('owner')).to.have.length(9);

    google.availableCapabilities.resolves([]);

    expect(await registry.resolveForUser('owner')).to.deep.equal([]);
  });

  for (const disabled of ['gmail', 'google_drive'] as const) {
    it(`preserves an operator's explicit ${disabled} disable when Google is enabled`, async () => {
      const registry = registryWithConfig(shippedConfig(true, disabled));
      google.availableCapabilities.resolves(['gmail.read', 'gmail.send', 'drive.read']);
      const remaining = disabled === 'gmail' ? 'google_drive' : 'gmail';

      expect(registry.getAllSupportedTools().map(tool => tool.id)).to.deep.equal([remaining]);

      expect((await registry.resolveForUser('owner')).map(tool => tool.name))
        .to.deep.equal(registry.getAllSchemas().map(schema => schema.name));
    });
  }

  it('keeps Gmail and Drive absent when the shipped Google flag is off', () => {
    const registry = registryWithConfig(shippedConfig());

    expect(registry.getAllSupportedTools()).to.deep.equal([]);
    sinon.assert.notCalled(google.availableCapabilities);
  });

  it('exposes the existing integrations catalog only with its dedicated flag and preserves explicit selections', async () => {
    const integrationService = sandbox.createStubInstance(IntegrationToolService);
    const integrationTool = new IntegrationsTool(integrationService);
    const disabled = new ToolRegistry(shippedConfig(),
      [integrationTool],
      personalContextScopes);
    const enabledConfig = shippedConfig(false, undefined, true);
    const enabled = new ToolRegistry(enabledConfig,
      [
      integrationTool, new GmailTool(google, enabledConfig), new GoogleDriveTool(google, enabledConfig),
    ],
      personalContextScopes);

    expect(disabled.getAllSupportedTools()).to.deep.equal([]);
    expect(enabled.getAllSupportedTools().map(tool => tool.id)).to.deep.equal(['integrations']);

    expect(await enabled.resolveForUser('owner', [])).to.deep.equal([]);
    expect(await enabled.resolveForUser('owner', [{ name: 'list_integrations' }]))
      .to.deep.equal([{ name: 'list_integrations' }]);
    expect(await enabled.resolveForUser('owner', [{ name: 'gmail_send' }])).to.deep.equal([]);

    sinon.assert.notCalled(integrationService.listIntegrations);
    sinon.assert.notCalled(integrationService.removeAccount);
    sinon.assert.notCalled(integrationService.setPrimaryAccount);
  });

  it('publishes bounded read schemas and an explicit sender for sending', () => {
    expect(gmail.getSchemas().map(schema => schema.name)).to.deep.equal([
      'gmail_search', 'gmail_read_message', 'gmail_read_thread', 'gmail_get_attachment', 'gmail_send',
    ]);
    expect(drive.getSchemas().map(schema => schema.name)).to.deep.equal([
      'google_drive_search', 'google_drive_metadata', 'google_drive_read', 'google_drive_download',
    ]);
    const send = gmail.getSchemas().find(schema => schema.name === 'gmail_send')!;

    expect(send.description).to.include('Calling this tool opens the approval request');
    expect(send.description).to.include('only after the user approves it there');
    expect(send.description).to.include('Conversational confirmation does not replace GAIA approval');
    expect(send.parameters).to.have.nested.property('properties.providerAccountId.description')
      .that.includes('Exact providerAccountId returned by list_integrations');
    expect(send.parameters).to.include({ type: 'object', additionalProperties: false });
    expect(send.parameters).to.have.property('required').that.includes('providerAccountId');
    const read = drive.getSchemas().find(schema => schema.name === 'google_drive_read')!;

    expect(read.parameters).to.have.nested.property('properties.limit.maximum', 8000);
    const thread = gmail.getSchemas().find(schema => schema.name === 'gmail_read_thread')!;

    expect(thread.parameters).to.have.nested.property('properties.maxMessages.maximum', 20);
    expect(thread.parameters).to.have.nested.property('properties.messageOffset.minimum', 0);
    expect(thread.parameters).not.to.have.nested.property('properties.offset');
    expect(thread.parameters).not.to.have.nested.property('properties.limit');
    expect(send.parameters).to.have.nested.property('properties.attachments.maxItems', 10);
  });

  it('requires exact mandatory approval only for sending', () => {
    expect(gmail.getApprovalPolicy().gmail_send).to.include({ mode: 'always', mandatory: true, preview: 'exact', approvalCategory: 'email_send' });
    expect(Object.keys(gmail.getApprovalPolicy())).to.deep.equal(['gmail_send']);
    expect(drive.getApprovalPolicy()).to.deep.equal({});
  });

  it('prepares sender and attachment details on the owner service before approval', async () => {
    const args = { providerAccountId: 'one', to: ['to@example.test'], subject: 'Subject', body: 'Body' };
    const prepared = { ...args, digest: 'prepared-digest' };
    google.prepareSend.resolves(prepared as never);

    expect(await gmail.prepareArguments('gmail_send', args, 'owner')).to.equal(prepared);

    sinon.assert.calledWithExactly(google.prepareSend, 'owner', args);

    for (const invalid of [null, [], 'mail']) {
      try {
        await gmail.prepareArguments('gmail_send', invalid, 'owner');

        expect.fail('Invalid send object must fail');
      } catch (error) {
        expect(error).to.be.instanceOf(TypeError);
      }
    }

    sinon.assert.calledOnce(google.prepareSend);
  });

  it('binds both Gmail and Drive reads through the owner service before checkpointing', async () => {
    const args = { query: 'report' };
    const prepared = { ...args, providerAccountId: 'account-a' };
    google.prepareRead.resolves(prepared);

    expect(await gmail.prepareArguments('gmail_search', args, 'owner')).to.equal(prepared);

    sinon.assert.calledWithExactly(google.prepareRead, 'owner', 'gmail.search', args);

    expect(await drive.prepareArguments('google_drive_search', args, 'owner')).to.equal(prepared);

    sinon.assert.calledWithExactly(google.prepareRead, 'owner', 'drive.search', args);

    expect(await gmail.prepareArguments('unknown', args, 'owner')).to.equal(args);

    sinon.assert.notCalled(google.prepareSend);
  });

  it('maps reads to the correct owner-scoped service operation', async () => {
    const args = { fileId: 'file', providerAccountId: 'one', offset: 20, limit: 100 };

    await drive.handle('google_drive_read', args, 'owner', 'conversation');

    sinon.assert.calledWithExactly(google.execute, 'owner', 'drive.read', args);
  });

  it('rejects send execution without the trusted run, invocation, and prepared digest', async () => {
    const contexts: (ToolExecutionContext | undefined)[] = [
      undefined, { userId: 'owner' }, { userId: 'owner', runId: 'run' },
    ];

    for (const context of contexts) {
      try {
        await gmail.handle('gmail_send', { digest: 'digest' }, 'owner', 'conversation', context);

        expect.fail('Missing authority must fail');
      } catch (error) {
        expect(error).to.be.instanceOf(ToolExecutionFailure).and.include({ code: 'tool_approval_required', retryable: false, outcome: 'not_executed' });
      }
    }

    try {
      await gmail.handle('gmail_send', {}, 'owner', 'conversation', {
        userId: 'owner', runId: 'run', invocation: { providerToolCallId: 'call', functionName: 'gmail_send' },
      });

      expect.fail('Unprepared email must fail');
    } catch (error) {
      expect(error).to.be.instanceOf(ToolExecutionFailure).and.have.property('code', 'tool_approval_required');
    }

    sinon.assert.notCalled(google.execute);
  });

  it('forwards trusted cancellation and dispatch authority independently of model arguments', async () => {
    const controller = new AbortController();
    const authorizeDispatch = sandbox.stub().resolves();
    const args = { digest: 'prepared-digest', operationKey: 'forged', authorizeDispatch: 'forged' };

    await gmail.handle('gmail_send', args, 'owner', 'conversation', {
      userId: 'owner', runId: 'run', invocation: { providerToolCallId: 'call', functionName: 'gmail_send' },
      abortSignal: controller.signal, authorizeDispatch,
    });

    sinon.assert.calledWithExactly(google.execute, 'owner', 'gmail.send', args, {
      operationKey: 'run:call', approvedDigest: 'prepared-digest', abortSignal: controller.signal, authorizeDispatch,
    });
  });
});
