import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { ToolRegistry } from '../../registry/ToolRegistry.js';
import type { MusicAppService } from '../../../../../application/services/media/MusicAppService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { MusicGenerationFailure } from '../../../../../domain/ports/ai/music/MusicGenerationProvider.js';
import { MusicGenerationTool } from './MusicGenerationTool.js';

describe('generate_music', () => {
  function setup(enabled = true) {
    const generate = sinon.stub().resolves({ id: 'saved', metadata: { musicContinuation: 'private' } });
    const service = { generate, models: () => enabled ? [{}] : [] } as unknown as MusicAppService;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('tools.capabilities.musicGeneration.enabled').returns(true);
    const tool = new MusicGenerationTool(service, config);
    return { tool, config, generate, call: tool.getFunctionMappings().generate_music };
  }

  it('requires an explicit chat opt-in even when tools are enabled by default', () => {
    const { tool, config } = setup();
    const registry = new ToolRegistry(config, [tool]);
    assert.equal(registry.findToolForFunction('generate_music'), tool);

    for (const enabled of [undefined, false]) {
      config.getOptionalBoolean.withArgs('tools.capabilities.musicGeneration.enabled').returns(enabled);
      assert.deepEqual(registry.getAllSupportedTools(), []);
      assert.equal(registry.findToolForFunction('generate_music'), undefined);
      assert.deepEqual(tool.getSchemas(), []);
    }
  });

  it('omits the function when no music model is registered', () => {
    const { tool } = setup(false);
    assert.deepEqual(tool.getSchemas(), []);
    assert.deepEqual(tool.getFunctionMappings(), {});
  });

  it('uses a single authorized attachment and returns only the GAIA receipt', async () => {
    const { call, generate } = setup();
    const signal = new AbortController().signal;
    const context = { triggerAudioIds: ['clip'], abortSignal: signal } as unknown as ToolExecutionContext;
    const result = await call({ prompt: ' Jazz ', referenceMediaId: 'attached' }, 'owner', 'chat', context);
    sinon.assert.calledOnceWithExactly(generate, 'owner', { prompt: 'Jazz', referenceMediaId: 'clip' }, signal);
    assert.deepEqual(result, { audio: [{ type: 'audio', mediaId: 'saved' }] });
  });

  it('rejects ambiguous, unselected, or range-limited input before the paid operation', async () => {
    const { call, generate } = setup();
    for (const triggerAudioIds of [[], ['a', 'b'], ['different']]) {
      const context = { triggerAudioIds } as unknown as ToolExecutionContext;
      await assert.rejects(call({ prompt: 'Jazz', referenceMediaId: 'a' }, 'owner', 'chat', context));
    }
    sinon.assert.notCalled(generate);
  });

  it('marks an unconfirmed save as an unknown non-retryable outcome', async () => {
    const { call, generate } = setup();
    generate.rejects(new MusicGenerationFailure('music_save_failed', 502, 'Check library', true));
    await assert.rejects(call({ prompt: 'Jazz' }, 'owner'), { retryable: false, outcome: 'unknown' });
    sinon.assert.calledOnce(generate);
  });
});
