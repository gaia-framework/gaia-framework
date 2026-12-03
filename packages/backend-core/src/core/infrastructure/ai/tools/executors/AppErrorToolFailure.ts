import { AppError } from '../../../../../shared/types/errorTypes.js';

const DEVICE_AVAILABILITY_MESSAGES = new Map<string, string>([
  ['temperature_driver_unconfigured', 'A real temperature sensor driver is not configured on this device. No temperature reading is available.'],
  ['servo_driver_unconfigured', 'A real servo driver is not configured on this device. The servo action is unavailable.'],
  ['brightness_driver_unconfigured', 'A brightness control driver is not configured on this device. Light dimming is unavailable.'],
  ['motion_sensor_unconfigured', 'A motion sensor is not configured on this device. No motion reading is available.'],
]);

const APP_ERROR_MESSAGES = new Map<string, string>([
  [
    'external_outcome_unknown',
    'The external operation may already have completed. Inspect the selected provider account before creating another operation. Do not automatically retry.'
  ],
  [
    'external_operation_conflict',
    'This invocation belongs to a different approved operation. Review the original operation before requesting another approval.'
  ],
  ['external_approval_required', 'Confirm the exact external operation in GAIA before it can execute.'],
  [
    'external_operation_not_dispatched',
    'The operation was not dispatched. Review the details and request a new approval.'
  ],
  [
    'external_operation_cancelled',
    'The operation was cancelled before dispatch. Request a new approval if the action is still intended.'
  ],
  [
    'external_operation_failed',
    'The provider rejected the earlier operation. Review its permissions and state before requesting a new approval.'
  ],
  [
    'calendar_approval_changed',
    'The calendar event, account or calendar changed after approval. Review a fresh preview and request approval again.'
  ],
  [
    'calendar_preview_incomplete',
    'The event exceeds the complete calendar preview limits. Review it in the provider before requesting a calendar change.'
  ],
  [
    'calendar_cancel_requires_organizer',
    'Only the organizer can cancel this meeting. Use the calendar respond action with declined to decline the invitation.'
  ],
  [
    'calendar_provider_time_mismatch',
    'The provider did not confirm the exact approved time. Inspect the event in the selected account before requesting another operation. Do not automatically retry.'
  ],
  [
    'microsoft_send_approval_changed',
    'The Outlook message changed after approval. Review the complete message and request approval again.'
  ],
  [
    'microsoft_reconnect_required',
    'Reconnect the selected Microsoft account in Integrations to grant the required access.'
  ],
  [
    'microsoft_token_acquisition_failed',
    'Microsoft authorization is temporarily unavailable. Check the operation status before requesting another action.'
  ],
  [
    'microsoft_capability_disabled',
    'The required Microsoft capability is disabled. Review enabled access for the selected account in Integrations.'
  ],
  [
    'microsoft_permission_denied',
    'Microsoft denied access. Check the selected account permissions and tenant consent before requesting a new approval.'
  ],
  ['microsoft_resource_not_found', 'The Microsoft resource was not found or is inaccessible in the selected account.'],
  [
    'microsoft_throttled',
    'Microsoft rejected this request because of throttling. Wait before requesting a new approved operation.'
  ],
  [
    'microsoft_cache_busy',
    'The selected Microsoft account is busy. Request a new preview and approval after its current operation completes.'
  ],
  ['microsoft_account_changed', 'The selected Microsoft account authority changed. Request a new preview and approval.'],
  [
    'google_send_outcome_unknown',
    'Gmail delivery is uncertain and the message may already have been sent. Check Sent mail in the selected Google account before sending again. Do not automatically retry.'
  ],
  [
    'google_send_operation_conflict',
    'This invocation already belongs to a different Gmail message. Review the original message and request a new approval if another send is intended.'
  ],
  ['google_send_approval_required', 'Confirm the complete Gmail message in GAIA before sending it.'],
  [
    'google_send_approval_changed',
    'The Gmail message changed after approval. Review the complete message and request approval again.'
  ],
  ['google_reconnect_required', 'Reconnect the selected Google account in Integrations to grant the required access.'],
  [
    'google_capability_disabled',
    'The required Google capability is disabled. Review enabled access for the selected account in Integrations.'
  ],
  [
    'google_revocation_pending',
    'Google disconnection is still pending. Retry Disconnect in Integrations before reconnecting this account.'
  ],
  ['google_account_required', 'Choose a default Google account for this service, or select an account explicitly.'],
  [
    'google_resource_changed',
    'The Google file changed after its download reference was created. Retrieve a new reference and review any new Gmail send approval.'
  ],
  [
    'google_download_not_found',
    'The Google download reference expired or is unavailable. Retrieve a new reference before using the file.'
  ],
  [
    'google_permission_denied',
    'Google denied access to this resource. Review the selected account and its granted permissions.'
  ],
  [
    'google_rate_limited',
    'Google has temporarily limited requests. Check the operation status before requesting another action.'
  ],
  [
    'google_transport_error',
    'The Google request could not be confirmed. Check its status before requesting another action.'
  ],
  ['connected_device_offline', 'The device is offline. Reconnect it before requesting another action.'],
  ['connected_device_not_found', 'The requested device is unavailable or you do not have access to it.'],
  ['connected_device_revoked', 'Access to this device has been revoked. It must be enrolled again before use.'],
  ['connected_device_permission_denied', 'The device does not allow the permission required for this action.'],
  ['connected_device_action_device_required', 'Specify a device for this action.'],
  ['connected_device_action_invalid', 'Specify a valid device action.'],
  ['connected_device_action_unsupported', 'The device does not support the requested action. Choose one of its advertised actions.'],
  ['connected_device_action_permission_unsupported', 'This tool supports only read or write permissions.'],
  ['connected_device_camera_arguments_invalid', 'The camera arguments are invalid. Check the tool schema and advertised device sources.'],
  ['connected_device_device_command_timeout', 'The device did not confirm completion before the timeout. Verify its state before repeating the action.'],
  ['camera_tool_execution_identity_unavailable', 'The camera action could not be authorized for this tool invocation.'],
  ['realtime_media_disabled', 'Realtime media is disabled on this GAIA backend.'],
  ['realtime_media_device_offline', 'The camera device is offline. Reconnect it before starting a stream.'],
  ['realtime_media_source_unavailable', 'The device does not advertise the requested camera source or profile.'],
  ['realtime_media_source_active', 'This camera source already has an active session. Use that session or stop it first.'],
  ['realtime_media_session_limit', 'The active camera session limit has been reached. Stop an existing session first.'],
  ['realtime_media_not_recordable', 'The camera session is not ready to record or has insufficient time remaining.'],
  ['realtime_media_not_capturable', 'The camera session is not ready to provide a frame.'],
  ['realtime_media_vision_disabled', 'Camera analysis is disabled on this GAIA backend.'],
  ['realtime_media_provider_unavailable', 'The realtime media provider is unavailable. Check its configuration and service health.'],
  ['realtime_media_operation_in_progress', 'This media operation is still in progress. Check its status instead of starting another.'],
  ['realtime_media_operation_outcome_unknown', 'The media operation outcome is uncertain. Check its status before requesting another action.'],
]);

const STATUS_MESSAGES = new Map<number, readonly [string, string]>([
  [400, ['tool_request_invalid', 'The tool request was invalid. Check the arguments against the tool schema.']],
  [401, ['tool_authentication_required', 'Authentication is required for this operation. Sign in or reconnect the integration.']],
  [403, ['tool_access_denied', 'This operation is not permitted. Check the required permissions or integration access.']],
  [404, ['tool_resource_unavailable', 'The requested resource is unavailable or you do not have access to it.']],
  [409, ['tool_state_conflict', 'The current resource state prevents this operation. Check its status before requesting another action.']],
  [413, ['tool_input_too_large', 'The supplied input exceeds the supported size limit. Use a smaller input.']],
  [415, ['tool_media_unsupported', 'This operation does not support the supplied media type.']],
  [422, ['tool_request_unprocessable', 'The tool could not process the supplied input. Check the arguments and supported capabilities.']],
  [429, ['tool_rate_limited', 'A service rate or usage limit has been reached. Check the limit before requesting another action.']],
  [503, ['tool_service_unavailable', 'A required service is unavailable. Check its configuration and health before requesting another action.']],
  [504, ['tool_service_timeout', 'A required service timed out. Completion is unconfirmed; verify the result before repeating the action.']],
]);

export function deviceActionUnavailableMessage(reason: unknown, status: unknown): string {
  const message = typeof reason === 'string' ? DEVICE_AVAILABILITY_MESSAGES.get(reason) : undefined;

  return message ?? (status === 'degraded'
    ? 'The device reports this action as degraded and is not accepting it. Check device health before requesting it again.'
    : 'The device reports this action as unavailable. Check its hardware and driver configuration.');
}

export function describeAppErrorForTool(error: AppError): { code: string; message: string } | undefined {
  if (!error.expose)
    return undefined;

  if (error.code === 'connected_device_action_unavailable') {
    const details: unknown = error.details;
    const availability = details && typeof details === 'object'
      ? details as { reason?: unknown; status?: unknown }
      : undefined;

    return {
      code: error.code,
      message: deviceActionUnavailableMessage(availability?.reason, availability?.status),
    };
  }

  if (error.code) {
    const message = APP_ERROR_MESSAGES.get(error.code);
    if (message)
      return { code: error.code, message };
  }

  const status = STATUS_MESSAGES.get(error.statusCode);

  return status ? { code: status[0], message: status[1] } : undefined;
}
