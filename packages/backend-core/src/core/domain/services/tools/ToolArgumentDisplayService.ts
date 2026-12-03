import {
  ToolArgumentDisplay,
  ToolArgumentDisplayPolicy,
  ToolArgumentDisplayRedaction,
} from "../../models/tools/ToolArgumentDisplay.js";
import { RunApprovalJsonValue } from "../../models/runs/RunApproval.js";

export interface BuildToolArgumentDisplayInput {
  rawArguments: RunApprovalJsonValue;
  displayPolicy?: ToolArgumentDisplayPolicy;
}

const REDACTED_VALUE = "[REDACTED]";

const SECRET_FIELD_PATTERN = /password|passphrase|token|secret|api[_-]?key|authorization|cookie|private[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|id[_-]?token|vnc[_-]?password/i;

const SECRET_URL_PARAMS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "code",
  "sig",
  "signature",
  "awsaccesskeyid",
  "key",
  "state",
]);

export class ToolArgumentDisplayService {
  buildDisplayArguments(input: BuildToolArgumentDisplayInput): ToolArgumentDisplay {
    const redactions: ToolArgumentDisplayRedaction[] = [];
    const collapsed: ToolArgumentDisplay["collapsed"] = [];

    const value = this.sanitizeValue({
      value: input.rawArguments,
      path: "$",
      fieldName: undefined,
      displayPolicy: input.displayPolicy,
      redactions,
      collapsed,
    });

    return { value, redactions, collapsed };
  }

  private sanitizeValue(params: {
    value: RunApprovalJsonValue;
    path: string;
    fieldName?: string;
    displayPolicy?: ToolArgumentDisplayPolicy;
    redactions: ToolArgumentDisplayRedaction[];
    collapsed: ToolArgumentDisplay["collapsed"];
  }): RunApprovalJsonValue {
    const fieldPolicy = params.fieldName
      ? params.displayPolicy?.fields?.[params.fieldName]
      : undefined;

    if (fieldPolicy?.collapsed) {
      params.collapsed.push({
        path: params.path,
        label: fieldPolicy.label,
        reason: "tool_display_policy",
      });
    }

    if (fieldPolicy?.visibility === "secret") {
      params.redactions.push({ path: params.path, reason: "tool_display_policy" });
      return REDACTED_VALUE;
    }

    if (params.fieldName && SECRET_FIELD_PATTERN.test(params.fieldName)) {
      params.redactions.push({ path: params.path, reason: "secret_field" });
      return REDACTED_VALUE;
    }

    if (typeof params.value === "string") {
      return this.redactUrlSecrets(params.value, params.path, params.redactions);
    }

    if (params.value === null || typeof params.value !== "object") {
      return params.value;
    }

    if (Array.isArray(params.value)) {
      return params.value.map((item, index) => this.sanitizeValue({
        value: item,
        path: `${params.path}[${index}]`,
        displayPolicy: params.displayPolicy,
        redactions: params.redactions,
        collapsed: params.collapsed,
      }));
    }

    const sanitized: Record<string, RunApprovalJsonValue> = {};
    for (const [key, value] of Object.entries(params.value)) {
      sanitized[key] = this.sanitizeValue({
        value,
        path: `${params.path}.${this.formatPathSegment(key)}`,
        fieldName: key,
        displayPolicy: params.displayPolicy,
        redactions: params.redactions,
        collapsed: params.collapsed,
      });
    }

    return sanitized;
  }

  private redactUrlSecrets(
    value: string,
    path: string,
    redactions: ToolArgumentDisplayRedaction[],
  ): string {
    let url: URL;

    try {
      url = new URL(value);
    } catch {
      return value;
    }

    let redacted = false;

    for (const paramName of Array.from(url.searchParams.keys())) {
      if (SECRET_URL_PARAMS.has(paramName.toLowerCase())) {
        url.searchParams.set(paramName, REDACTED_VALUE);
        redacted = true;
      }
    }

    if (url.hash.startsWith("#")) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      let hashRedacted = false;

      for (const paramName of Array.from(hashParams.keys())) {
        if (SECRET_URL_PARAMS.has(paramName.toLowerCase())) {
          hashParams.set(paramName, REDACTED_VALUE);
          hashRedacted = true;
        }
      }

      if (hashRedacted) {
        url.hash = hashParams.toString();
        redacted = true;
      }
    }

    if (redacted) {
      redactions.push({ path, reason: "secret_url_param" });
    }

    return redacted ? url.toString() : value;
  }

  private formatPathSegment(key: string): string {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
      ? key
      : `[${JSON.stringify(key)}]`;
  }
}
