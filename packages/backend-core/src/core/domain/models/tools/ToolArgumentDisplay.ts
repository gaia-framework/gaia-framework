import type { RunApprovalJsonValue } from "../runs/RunApproval.js";

export type ToolArgumentVisibility = "normal" | "secret";

export interface ToolArgumentFieldDisplayPolicy {
  visibility?: ToolArgumentVisibility;
  label?: string;
  collapsed?: boolean;
}

export interface ToolArgumentDisplayPolicy {
  fields?: Record<string, ToolArgumentFieldDisplayPolicy>;
}

export type ToolArgumentDisplayRedactionReason =
  | "tool_display_policy"
  | "secret_field"
  | "secret_url_param";

export interface ToolArgumentDisplayRedaction {
  path: string;
  reason: ToolArgumentDisplayRedactionReason;
}

export interface ToolArgumentDisplayCollapsedField {
  path: string;
  label?: string;
  reason: "tool_display_policy";
}

export interface ToolArgumentDisplay {
  value: RunApprovalJsonValue;
  redactions: ToolArgumentDisplayRedaction[];
  collapsed: ToolArgumentDisplayCollapsedField[];
}