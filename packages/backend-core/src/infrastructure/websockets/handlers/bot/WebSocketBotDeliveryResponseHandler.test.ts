import { expect } from 'chai';
import sinon from 'sinon';
import { ToolInvocationCoordinator } from '../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { WebSocketBotDeliveryResponseHandler } from './WebSocketBotDeliveryResponseHandler.js';

describe('WebSocketBotDeliveryResponseHandler', () => {
  it('settles a valid acknowledged delivery response', async () => {
    const coordinator = sinon.createStubInstance(ToolInvocationCoordinator);
    const handler = new WebSocketBotDeliveryResponseHandler(coordinator);
    const response = { id: 'attempt-1', ok: true, result: { outcome: 'delivered' } };

    await handler.handle(context(response));

    sinon.assert.calledOnceWithExactly(
      coordinator.settle,
      'attempt-1',
      true,
      response,
      'bot-delivery',
    );
  });

  it('settles a bounded structured failure without exposing additional fields', async () => {
    const coordinator = sinon.createStubInstance(ToolInvocationCoordinator);
    const handler = new WebSocketBotDeliveryResponseHandler(coordinator);

    await handler.handle(context({
      id: 'attempt-1',
      ok: false,
      error: {
        code: 'platform_rate_limited',
        retryable: true,
        outcome: 'not_sent',
        providerPayload: 'must not pass through',
      },
    }));

    expect(coordinator.settle.firstCall.args[2]).to.deep.equal({
      id: 'attempt-1',
      ok: false,
      error: { code: 'platform_rate_limited', retryable: true, outcome: 'not_sent' },
    });
  });

  it('ignores malformed, forged, and oversized acknowledgements', async () => {
    const coordinator = sinon.createStubInstance(ToolInvocationCoordinator);
    const handler = new WebSocketBotDeliveryResponseHandler(coordinator);
    await handler.handle(context({ id: 'attempt-1', ok: true, result: { outcome: 'unknown' } }));
    await handler.handle(context({ id: 'attempt-1', ok: false, error: { code: 'x', retryable: 'yes', outcome: 'not_sent' } }));
    await handler.handle(context({ id: 'attempt-1', ok: true, result: { outcome: 'delivered' }, padding: 'x'.repeat(17_000) }));

    sinon.assert.notCalled(coordinator.settle);
  });

  function context(data: unknown): any {
    return {
      socket: { route: 'bot' },
      message: { data },
      messageType: 'json',
      connectionId: 'connection-1',
    };
  }
});
