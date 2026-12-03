import { personalContextScopes } from '../../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { getBundledSubagentPromptTemplates } from '../../../../prompts/GaiaPromptTemplateLoader.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { SubagentAppService } from '../../../../../application/services/subagents/SubagentAppService.js';
import { SubagentProgressService } from '../../../../../application/services/subagents/SubagentProgressService.js';
import { SubagentRunCoordinatorImpl } from '../../../../../application/services/subagents/SubagentRunCoordinatorImpl.js';
import { KnexSubagentRepository } from '../../../../persistence/repositories/subagents/KnexSubagentRepository.js';
import { RunRepositoryImpl } from '../../../../persistence/repositories/runs/RunRepositoryImpl.js';
import { RunExecutionSnapshotRepositoryImpl } from '../../../../persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js';
import { MessageRepositoryImpl } from '../../../../persistence/repositories/messages/MessageRepositoryImpl.js';
import { RegisteredToolSelectionCatalog } from '../../../../services/tools/RegisteredToolSelectionCatalog.js';
import { SubagentPolicyResolver } from '../../../../../application/policies/subagents/SubagentPolicyResolver.js';
import { ToolRegistry } from '../../registry/ToolRegistry.js';
import { SubagentTool } from './SubagentTool.js';
import { SubagentReportTool } from './SubagentReportTool.js';

describe('Already admitted subagents after disabling new delegation', () => {
  it('retains real registry resolution and captured authority for coordination and reports', async () => {
    const config = sinon.createStubInstance(ConfigService);
    for (const key of ['runs.subagents.enabled', 'tools.capabilities.subagents.enabled', 'tools.capabilities.subagent_progress.enabled', 'tools.defaults.enabled'])
      config.getOptional.withArgs(key).returns(false);
    const workers = sinon.createStubInstance(KnexSubagentRepository);
    const runs = sinon.createStubInstance(RunRepositoryImpl);
    const snapshots = sinon.createStubInstance(RunExecutionSnapshotRepositoryImpl);
    const service = sinon.createStubInstance(SubagentAppService);
    const progress = sinon.createStubInstance(SubagentProgressService);
    let registry: ToolRegistry;
    const coordinator = new SubagentRunCoordinatorImpl(workers, runs, sinon.createStubInstance(MessageRepositoryImpl), service,
      config, snapshots, () => new RegisteredToolSelectionCatalog(registry));
    const tool = new SubagentTool(service, workers, coordinator, getBundledSubagentPromptTemplates(), progress);
    const report = new SubagentReportTool(progress, config);
    registry = new ToolRegistry(config,
      [tool, report],
      personalContextScopes);
    const now = new Date();
    const parent = { id: 'parent', userId: 'owner', conversationId: 'chat', status: 'running' as const,
      triggerMessageId: 'trigger', engineType: 'native' as const, createdAt: now, updatedAt: now };
    runs.getById.withArgs('parent').resolves(parent);
    runs.getById.withArgs('child').resolves({ ...parent, id: 'child', parentRunId: 'parent', subagentId: 'worker' });
    snapshots.getByRunId.withArgs('parent').resolves({ runId: 'parent', createdAt: now, updatedAt: now, input: {
      runId: 'parent', userId: 'owner', conversationId: 'chat', triggerMessageId: 'trigger', model: 'model',
      instructions: '', subagentCoordination: true, trimmedMessageHistory: [], tools: [], } });
    snapshots.getByRunId.withArgs('child').resolves({ runId: 'child', createdAt: now, updatedAt: now, input: {
      runId: 'child', userId: 'owner', conversationId: 'chat', triggerMessageId: 'trigger', model: 'model',
      instructions: '', subagentBudget: true, trimmedMessageHistory: [], tools: [{ name: 'subagent_report' }], } });
    for (const name of ['subagent_wait', 'subagent_update', 'subagent_list', 'subagent_inspect', 'subagent_stop', 'subagent_close']) {
      assert.equal(registry.findToolForFunction(name), tool);
      await coordinator.assertToolAllowed('parent', 'owner', name);
    }
    assert.equal(registry.findToolForFunction('subagent_report'), report);
    await coordinator.assertToolAllowed('child', 'owner', 'subagent_report');
    assert.deepEqual(registry.getAllSchemas(), []);
    assert.equal(new SubagentPolicyResolver(config, () => new RegisteredToolSelectionCatalog(registry), getBundledSubagentPromptTemplates())
      .isEnabled({ delegation: { enabled: true } }), false);
    await assert.rejects(coordinator.assertToolAllowed('parent', 'owner', 'subagent_report'), { code: 'tool_scope_denied' });
    await assert.rejects(coordinator.assertToolAllowed('parent', 'foreign', 'subagent_wait'), { code: 'tool_scope_denied' });
    runs.getById.withArgs('parent').resolves({ ...parent, cancelRequestedAt: now });
    await assert.rejects(coordinator.assertToolAllowed('child', 'owner', 'subagent_report'), /stopped accepting work/);
  });
});
