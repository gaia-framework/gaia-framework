import {
  defineFunctionToolSchemas,
  type FunctionToolParameterProperty,
} from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

const jsonValueSchema: FunctionToolParameterProperty = {
  oneOf: [
    { type: "string" },
    { type: "number" },
    { type: "boolean" },
    { type: "object" },
    { type: "array" },
    { type: "null" },
  ],
};

const eventRuleConditionProperties: Record<string, FunctionToolParameterProperty> = {
  operator: { type: "string" },
  path: { type: "string" },
  value: {
    ...jsonValueSchema,
    description: "Expected JSON value for payload_equals, or a finite number for numeric comparisons.",
  },
  start: { type: "string" },
  end: { type: "string" },
  timezone: { type: "string" },
};

const effectDelaySchema: FunctionToolParameterProperty = {
  type: "number",
  description: "Optional delay before this effect runs. Omit or use 0 for immediate execution; valid positive values are 1 to 300 seconds.",
};

const commonEffectProperties: Record<string, FunctionToolParameterProperty> = {
  id: { type: "string" },
  enabled: { type: "boolean" },
  required: { type: "boolean" },
  delaySeconds: effectDelaySchema,
  label: { type: "string" },
};

const deviceEffectTargetSchema: FunctionToolParameterProperty = {
  oneOf: [
    { type: "object", required: ["kind"], properties: { kind: { type: "string", enum: ["event_device"] } } },
    { type: "object", required: ["kind", "deviceId"], properties: { kind: { type: "string", enum: ["device"] }, deviceId: { type: "string" } } },
  ],
};

export const connectedDeviceToolSchemas = defineFunctionToolSchemas({
  connected_device_list_devices: {
    name: "connected_device_list_devices",
    description: "List the user's connected devices with status, exact deviceId values, and advertised action/event capabilities. Use deviceId, never label or deviceName, when targeting another connected-device tool.",
    parameters: {
      type: "object",
      properties: {
        includeRevoked: {
          type: "boolean",
          description: "Whether to include revoked durable device records. Defaults to false.",
        },
      },
    },
  },
  connected_device_list_events: {
    name: "connected_device_list_events",
    description: "List recent sensor/perception events reported by connected devices.",
    parameters: {
      type: "object",
      properties: {
        deviceId: {
          type: "string",
          description: "Optional connected device id. If omitted, events from all non-revoked devices are returned.",
        },
        eventType: {
          type: "string",
          description: "Optional event type filter, such as sensor.temperature.reading.",
        },
        limit: {
          type: "number",
          description: "Maximum events to return, from 1 to 100. Defaults to 20.",
        },
      },
    },
  },
  connected_device_list_event_rules: {
    name: "connected_device_list_event_rules",
    description: "List connected-device event rules that watch device events and run one or more effects such as notifications, messages, AI runs, or device actions.",
    parameters: {
      type: "object",
      properties: {
        deviceId: {
          type: "string",
          description: "Optional connected device id to filter rules for one device.",
        },
        eventType: {
          type: "string",
          description: "Optional event type filter, such as sensor.motion.detected.",
        },
        enabled: {
          type: "boolean",
          description: "Optional enabled-state filter.",
        },
        limit: {
          type: "number",
          description: "Maximum rules to return, from 1 to 100. Defaults to 20.",
        },
      },
    },
  },
  connected_device_invoke_action: {
    name: "connected_device_invoke_action",
    description: "Invoke an exact advertised action on one owned connected device immediately. Use semantic tools such as lights_turn_on for common concepts when available; use this for dynamic device capabilities like Arduino or ESP32 actions.",
    parameters: {
      type: "object",
      required: ["deviceId", "action"],
      properties: {
        deviceId: {
          type: "string",
          description: "Exact UUID from connected_device_list_devices.devices[].deviceId. This tool requires an explicit device id; never pass a label or device name.",
        },
        action: {
          type: "string",
          description: "Exact advertised connected-device action name, such as led_set_state.",
        },
        payload: {
          ...jsonValueSchema,
          description: "Optional JSON-compatible payload for the exact action. Prefer descriptor-shaped values from connected_device_list_devices.",
        },
        requiredPermission: {
          type: "string",
          enum: ["read", "write"],
          description: "Permission required for this action. Defaults to write. Shell and GUI are intentionally unavailable through this generic chat tool.",
        },
        timeoutMs: {
          type: "number",
          description: "Optional timeout in milliseconds for the action result.",
        },
      },
    },
  },
  connected_device_create_event_rule: {
    name: "connected_device_create_event_rule",
    description: "Create a connected-device event rule with one or more effects. Effects can notify, post a message, run GAIA, or invoke an exact connected-device action.",
    parameters: {
      type: "object",
      required: ["eventType", "effects"],
      properties: {
        name: {
          type: "string",
          description: "Friendly rule name.",
        },
        deviceId: {
          type: "string",
          description: "Optional connected device id. If omitted, the rule watches this event type from any owned device.",
        },
        eventType: {
          type: "string",
          description: "Device event type to watch, such as sensor.motion.detected.",
        },
        condition: {
          type: "object",
          description: "Optional safe condition. Supported operators: payload_equals, number_greater_than, number_less_than, time_window.",
          properties: eventRuleConditionProperties,
        },
        cooldownSeconds: {
          type: "number",
          description: "Cooldown between triggers. AI-run rules have a minimum of 30 seconds. Defaults to 300.",
        },
        failureBackoffSeconds: {
          type: "number",
          description: "Backoff after delivery failures before another delivery attempt. AI-run rules have a minimum of 60 seconds. Defaults to 60.",
        },
        hourlyAttemptLimit: {
          type: "number",
          description: "Maximum delivery attempts per hour, counting successful and failed deliveries. Defaults to 12; maximum is 10000.",
        },
        effects: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          description: "Ordered effects to perform when the rule matches. Each effect has type, optional id/label, enabled, and required.",
          items: {
            oneOf: [
              {
                type: "object",
                required: ["type"],
                properties: {
                  ...commonEffectProperties,
                  type: { type: "string", enum: ["notify"] },
                  title: { type: "string" },
                  message: { type: "string" },
                },
              },
              {
                type: "object",
                required: ["type"],
                properties: {
                  ...commonEffectProperties,
                  type: { type: "string", enum: ["post_message"] },
                  delivery: { type: "string", enum: ["origin_conversation", "dedicated_conversation"] },
                  title: { type: "string" },
                  message: { type: "string" },
                  notify: { type: "boolean" },
                  includeEventMedia: { type: "boolean", description: "Attach media referenced by the triggering device event, such as a camera snapshot." },
                },
              },
              {
                type: "object",
                required: ["type", "instructions"],
                properties: {
                  ...commonEffectProperties,
                  type: { type: "string", enum: ["run_ai"] },
                  delivery: { type: "string", enum: ["origin_conversation", "dedicated_conversation"] },
                  title: { type: "string" },
                  message: { type: "string" },
                  instructions: { type: "string" },
                  notifyOnCompletion: { type: "boolean" },
                  includeEventMedia: { type: "boolean", description: "Attach media referenced by the triggering device event so GAIA can inspect it." },
                },
              },
              {
                type: "object",
                required: ["type", "action"],
                properties: {
                  ...commonEffectProperties,
                  type: { type: "string", enum: ["invoke_device_action"] },
                  target: {
                    ...deviceEffectTargetSchema,
                    description: "Use event_device to invoke the action on the device that emitted the event, or device for a specific owned target device.",
                  },
                  action: { type: "string", description: "Exact connected-device action name, such as lights_turn_on." },
                  payload: jsonValueSchema,
                  requiredPermission: { type: "string", enum: ["read", "write", "shell", "gui"] },
                  timeoutMs: { type: "number" },
                },
              },
              {
                type: "object",
                required: ["type", "operation", "sourceId", "profileId"],
                properties: {
                  ...commonEffectProperties,
                  type: { type: "string", enum: ["realtime_media"] },
                  target: deviceEffectTargetSchema,
                  operation: { type: "string", enum: ["start_stream", "start_recording", "analyze_stream"] },
                  sourceId: { type: "string" },
                  profileId: { type: "string" },
                  maximumSeconds: { type: "number" },
                  prompt: { type: "string" },
                  frameCount: { type: "number" },
                  retainEvidence: { type: "boolean" },
                },
              },
            ],
          },
        },
      },
    },
  },
  connected_device_update_event_rule: {
    name: "connected_device_update_event_rule",
    description: "Update a connected-device event rule, including enable/disable, condition, cooldown, or effects.",
    parameters: {
      type: "object",
      required: ["ruleId"],
      properties: {
        ruleId: { type: "string" },
        name: { type: "string" },
        enabled: { type: "boolean" },
        deviceId: { type: "string" },
        eventType: { type: "string" },
        condition: {
          type: "object",
          properties: eventRuleConditionProperties,
        },
        cooldownSeconds: { type: "number" },
        failureBackoffSeconds: { type: "number" },
        hourlyAttemptLimit: { type: "number" },
        effects: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          description: "Full replacement ordered effect list. Uses the same effect objects as connected_device_create_event_rule.",
          items: {
            type: "object",
            properties: {
              ...commonEffectProperties,
              type: { type: "string", enum: ["notify", "post_message", "run_ai", "invoke_device_action", "realtime_media"] },
              delivery: { type: "string", enum: ["notification_only", "origin_conversation", "dedicated_conversation"] },
              title: { type: "string" },
              message: { type: "string" },
              instructions: { type: "string" },
              notify: { type: "boolean" },
              notifyOnCompletion: { type: "boolean" },
              includeEventMedia: { type: "boolean" },
              target: { type: "object" },
              action: { type: "string" },
              payload: jsonValueSchema,
              requiredPermission: { type: "string", enum: ["read", "write", "shell", "gui"] },
              timeoutMs: { type: "number" },
              operation: { type: "string", enum: ["start_stream", "start_recording", "analyze_stream"] },
              sourceId: { type: "string" },
              profileId: { type: "string" },
              maximumSeconds: { type: "number" },
              prompt: { type: "string" },
              frameCount: { type: "number" },
              retainEvidence: { type: "boolean" },
            },
          },
        },
      },
    },
  },
  connected_device_delete_event_rule: {
    name: "connected_device_delete_event_rule",
    description: "Delete a connected-device event rule.",
    parameters: {
      type: "object",
      required: ["ruleId"],
      properties: {
        ruleId: {
          type: "string",
          description: "Connected-device event rule id.",
        },
      },
    },
  },
  connected_device_start_stream: {
    name: "connected_device_start_stream",
    description: "Start one bounded live stream from an exact owned connected-device media source after user approval.",
    parameters: { type: "object", additionalProperties: false, required: ["deviceId", "sourceId", "profileId"], properties: {
      deviceId: { type: "string", description: "Exact device UUID from connected_device_list_devices." },
      sourceId: { type: "string", description: "Exact advertised realtime media source id." },
      profileId: { type: "string", description: "Exact advertised source profile id." },
      maximumSeconds: { type: "number", minimum: 30, maximum: 86400, description: "Optional bounded stream duration in whole seconds." },
    } },
  },
  connected_device_stop_stream: {
    name: "connected_device_stop_stream",
    description: "Stop an owned realtime connected-device stream.",
    parameters: { type: "object", additionalProperties: false, required: ["sessionId"], properties: { sessionId: { type: "string" } } },
  },
  connected_device_start_recording: {
    name: "connected_device_start_recording",
    description: "Start a bounded MP4 recording of an owned live connected-device stream after user approval. Defaults to 60 seconds.",
    parameters: { type: "object", additionalProperties: false, required: ["sessionId"], properties: {
      sessionId: { type: "string" },
      durationSeconds: { type: "number", minimum: 5, maximum: 86400, description: "Requested recording duration in whole seconds. Defaults to 60 and is capped by configured and session limits." },
    } },
  },
  connected_device_stop_recording: {
    name: "connected_device_stop_recording",
    description: "Stop and finalize an owned realtime stream recording.",
    parameters: { type: "object", additionalProperties: false, required: ["recordingId"], properties: { recordingId: { type: "string" } } },
  },
  connected_device_capture_stream_frame: {
    name: "connected_device_capture_stream_frame",
    description: "Capture one JPEG frame from an owned live connected-device stream after user approval.",
    parameters: { type: "object", additionalProperties: false, required: ["sessionId"], properties: { sessionId: { type: "string" } } },
  },
  connected_device_analyze_stream: {
    name: "connected_device_analyze_stream",
    description: "Queue bounded visual analysis of one to five sampled frames from an owned live stream after user approval.",
    parameters: { type: "object", additionalProperties: false, required: ["sessionId", "prompt"], properties: {
      sessionId: { type: "string" },
      prompt: { type: "string", description: "Question or inspection task for the sampled frames." },
      frameCount: { type: "number", minimum: 1, maximum: 5, description: "One to five frames, at least one second apart." },
      retainEvidence: { type: "boolean", description: "List sampled frames in Media Library when true; otherwise delete them after the analysis finishes." },
    } },
  },
  connected_device_get_recording: {
    name: "connected_device_get_recording",
    description: "Read the durable status of an owned connected-device recording, including its Media Library id when ready.",
    parameters: { type: "object", additionalProperties: false, required: ["recordingId"], properties: { recordingId: { type: "string" } } },
  },
  connected_device_get_analysis: {
    name: "connected_device_get_analysis",
    description: "Read the durable status of an owned connected-device analysis, including conversation and Run ids as they become available.",
    parameters: { type: "object", additionalProperties: false, required: ["analysisId"], properties: { analysisId: { type: "string" } } },
  },
});
