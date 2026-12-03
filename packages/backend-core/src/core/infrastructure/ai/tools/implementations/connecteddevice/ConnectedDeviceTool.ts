import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { connectedDeviceToolSchemas } from "./schemas.js";
import { ConnectedDeviceToolService } from "./ConnectedDeviceToolService.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";

@injectable()
export class ConnectedDeviceTool extends BaseTool {
  id = "connectedDevice";
  description = "Connected Device visibility tool";

  constructor(
    @inject(CoreTypes.ConnectedDeviceToolService)
    private readonly connectedDeviceToolService: ConnectedDeviceToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: connectedDeviceToolSchemas.connected_device_list_devices,
        handler: (args: any, userId: string) => this.connectedDeviceToolService.listDevices(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_list_events,
        handler: (args: any, userId: string) => this.connectedDeviceToolService.listEvents(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_list_event_rules,
        handler: (args: any, userId: string) => this.connectedDeviceToolService.listEventRules(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_invoke_action,
        handler: (args: any, userId: string) => this.connectedDeviceToolService.invokeAction(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_create_event_rule,
        approval: { mode: "always", approvalCategory: "connected_device_automation", summary: "Allow this connected-device automation rule to be created" },
        handler: (args: any, userId: string, conversationId?: string) =>
          this.connectedDeviceToolService.createEventRule(userId, args, conversationId),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_update_event_rule,
        approval: { mode: "always", approvalCategory: "connected_device_automation", summary: "Allow this connected-device automation rule to be updated" },
        handler: (args: any, userId: string, conversationId?: string) =>
          this.connectedDeviceToolService.updateEventRule(userId, args, conversationId),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_delete_event_rule,
        handler: (args: any, userId: string) => this.connectedDeviceToolService.deleteEventRule(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_start_stream,
        approval: { mode: "always", approvalCategory: "connected_device_camera", summary: "Allow this connected device camera to start streaming" },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.connectedDeviceToolService.startRealtimeMedia(userId, args, context),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_stop_stream,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.connectedDeviceToolService.stopRealtimeMedia(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_start_recording,
        approval: { mode: "always", approvalCategory: "connected_device_camera", summary: "Allow recording from this connected device camera" },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.connectedDeviceToolService.startRealtimeMediaRecording(userId, args, context),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_stop_recording,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.connectedDeviceToolService.stopRealtimeMediaRecording(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_capture_stream_frame,
        approval: { mode: "always", approvalCategory: "connected_device_camera", summary: "Allow a frame to be captured from this connected device stream" },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.connectedDeviceToolService.captureRealtimeMediaFrame(userId, args, context),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_analyze_stream,
        approval: { mode: "always", approvalCategory: "connected_device_camera", summary: "Allow bounded visual analysis of this connected device stream" },
        handler: (args: any, userId: string, _conversationId?: string, context?: ToolExecutionContext) => this.connectedDeviceToolService.analyzeRealtimeMedia(userId, args, context),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_get_recording,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.connectedDeviceToolService.getRealtimeMediaRecording(userId, args),
      },
      {
        schema: connectedDeviceToolSchemas.connected_device_get_analysis,
        approval: { mode: "allow" },
        handler: (args: any, userId: string) => this.connectedDeviceToolService.getRealtimeMediaAnalysis(userId, args),
      },
    ];
  }
}
