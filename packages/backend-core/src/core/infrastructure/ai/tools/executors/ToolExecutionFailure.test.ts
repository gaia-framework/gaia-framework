import { expect } from 'chai';
import { ZodError } from 'zod';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { OperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { ToolExecutionFailure, toModelVisibleToolFailure } from './ToolExecutionFailure.js';

const privateText = 'private-token /home/operator/private-file https://internal.example/?secret=private-token';

describe('model-visible tool failures', () => {
  it('explains an unconfigured sensor without exposing device error text or metadata', () => {
    const error = new AppError(409, privateText, {
      code: 'connected_device_action_unavailable',
      details: { reason: 'temperature_driver_unconfigured', action: privateText, componentId: privateText },
      cause: new Error(privateText),
    });

    const result = toModelVisibleToolFailure(error);

    expect(result).to.deep.equal({
      ok: false,
      error: {
        code: 'connected_device_action_unavailable',
        message: 'A real temperature sensor driver is not configured on this device. No temperature reading is available.',
        retryable: false,
        outcome: 'unknown',
      },
    });
    expect(JSON.stringify(result)).not.to.contain('private');
  });

  for (const reason of [privateText, 'constructor', undefined, { secret: privateText }]) {
    it(`uses a fixed explanation for an unrecognized availability reason (${typeof reason})`, () => {
      const result = toModelVisibleToolFailure(new AppError(409, privateText, {
        code: 'connected_device_action_unavailable',
        details: { status: 'degraded', reason },
      }));

      expect(result.error.message).to.equal('The device reports this action as degraded and is not accepting it. Check device health before requesting it again.');
      expect(JSON.stringify(result)).not.to.contain('private');
    });
  }

  for (const [code, phrase] of [
    ['connected_device_offline', 'offline'],
    ['connected_device_permission_denied', 'permission'],
    ['connected_device_action_unsupported', 'advertised actions'],
    ['realtime_media_disabled', 'disabled'],
    ['realtime_media_operation_outcome_unknown', 'uncertain'],
    ['connected_device_device_command_timeout', 'Verify its state'],
  ]) {
    it(`explains ${code} without allowing replay`, () => {
      const result = toModelVisibleToolFailure(new AppError(409, privateText, {
        code,
        details: { internal: privateText },
      }));

      expect(result.error).to.include({ code, retryable: false, outcome: 'unknown' });
      expect(result.error.message).to.contain(phrase);
      expect(JSON.stringify(result)).not.to.contain('private');
    });
  }

  for (const [status, code] of [
    [400, 'tool_request_invalid'], [401, 'tool_authentication_required'],
    [403, 'tool_access_denied'], [404, 'tool_resource_unavailable'],
    [409, 'tool_state_conflict'], [413, 'tool_input_too_large'],
    [415, 'tool_media_unsupported'], [422, 'tool_request_unprocessable'],
    [429, 'tool_rate_limited'], [503, 'tool_service_unavailable'], [504, 'tool_service_timeout'],
  ] as const) {
    it(`describes application HTTP ${status} without exposing arbitrary codes or details`, () => {
      const result = toModelVisibleToolFailure(new AppError(status, privateText, {
        code: privateText,
        details: { response: privateText },
        cause: new Error(privateText),
      }));

      expect(result.error).to.include({ code, retryable: false, outcome: 'unknown' });
      expect(JSON.stringify(result)).not.to.contain('private');
    });
  }

  for (const error of [
    new Error(privateText),
    { code: 'connected_device_offline', message: privateText, statusCode: 409 },
    new AppError(500, privateText),
    new AppError(403, privateText, { expose: false }),
    new AppError(409, privateText, { code: 'connected_device_offline', expose: false }),
    new AppError(500, privateText, { code: 'constructor' }),
    privateText,
    null,
  ]) {
    it('keeps unknown or explicitly private exceptions masked', () => {
      expect(toModelVisibleToolFailure(error)).to.deep.equal({
        ok: false,
        error: {
          code: 'tool_execution_failed',
          message: 'The tool could not be completed safely.',
          retryable: false,
          outcome: 'unknown',
        },
      });
    });
  }

  it('reconstructs a safe provider explanation without inheriting retry permissions', () => {
    const error = new AIExecutionFailure({
      code: 'provider_rate_limited',
      message: privateText,
      category: privateText,
      statusCode: 429,
      retryable: true,
    }, { cause: new Error(privateText) });

    const result = toModelVisibleToolFailure(error);

    expect(result.error).to.deep.equal({
      code: 'provider_rate_limited',
      message: 'The model provider is temporarily rate limited. Please try again shortly.',
      retryable: false,
      outcome: 'unknown',
    });
  });

  it('explains schema validation without forwarding custom messages, field paths or input', () => {
    const error = new ZodError([{ code: 'custom', path: [privateText], message: privateText }]);

    const result = toModelVisibleToolFailure(error);

    expect(result.error).to.include({ code: 'invalid_tool_arguments', retryable: false, outcome: 'unknown' });
    expect(result.error.message).to.contain('required fields, types and supported values');
    expect(JSON.stringify(result)).not.to.contain('private');
  });

  it('preserves the explicit public tool-failure and retry contract', () => {
    const result = toModelVisibleToolFailure(new ToolExecutionFailure(
      'invalid_tool_arguments', true, 'not_executed', 'Choose a supported option.',
      { cause: new Error(privateText) },
    ));

    expect(result.error).to.deep.equal({
      code: 'invalid_tool_arguments',
      message: 'Choose a supported option.',
      retryable: true,
      outcome: 'not_executed',
    });
  });

  for (const error of [
    new VoiceContextSuspended('task-1', 'hold-1', 'Which device?'),
    new OperationCancelledError(),
    new AIExecutionFailure({
      code: 'operation_cancelled', message: 'Cancelled', retryable: false, category: 'cancelled', statusCode: 499,
    }),
  ]) {
    it('preserves suspension and cancellation as control flow', () => {
      expect(() => toModelVisibleToolFailure(error)).to.throw(error);
    });
  }
});
