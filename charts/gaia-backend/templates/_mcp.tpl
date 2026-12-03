{{- define "gaia-backend.mcpConfigKeys" -}}
MCP_ENABLED: GAIA_CONFIG_mcp_enabled
MCP_ENABLE_REMOTE: GAIA_CONFIG_mcp_transports_remote_enabled
MCP_TOOL_ENABLED: GAIA_CONFIG_tools_capabilities_mcp_enabled
MCP_EXECUTION_MODE: GAIA_CONFIG_mcp_executionMode
MCP_GATEWAY_URL: GAIA_CONFIG_mcp_gateway_url
MCP_GATEWAY_CA_FILE: GAIA_CONFIG_mcp_gateway_caFile
MCP_GATEWAY_CERT_FILE: GAIA_CONFIG_mcp_gateway_certFile
MCP_GATEWAY_KEY_FILE: GAIA_CONFIG_mcp_gateway_keyFile
{{- end -}}

{{/* Per-key GAIA overrides accept dotted paths as well as single-underscore separators.
     An override for a parent object can contain a chart-owned leaf. */}}
{{- define "gaia-backend.validateMcpConfigOverride" -}}
{{- $entry := .entry -}}
{{- $suffix := trimPrefix "GAIA_CONFIG_" $entry.name -}}
{{- if not (contains "__" $suffix) -}}{{/* Escaped underscores and dashes do not occur in the owned paths. */}}
{{- $path := trimAll "." (regexReplaceAll "[._]+" $suffix ".") -}}
{{- range $source, $key := .keys -}}
  {{- $owned := replace "_" "." (trimPrefix "GAIA_CONFIG_" $key) -}}
  {{- if eq $path $owned -}}
    {{- fail (printf "extraEnv must not override chart-owned environment variable %s" $entry.name) -}}
  {{- else if hasPrefix (printf "%s." $path) $owned -}}
    {{- if not (hasKey $entry "value") -}}
      {{- fail (printf "Set individual GAIA config keys when using valueFrom for %s" $entry.name) -}}
    {{- end -}}
    {{- $value := mustFromJson (toString $entry.value) -}}
    {{- $present := true -}}
    {{- range $part := splitList "." (trimPrefix (printf "%s." $path) $owned) -}}
      {{- if not (kindIs "map" $value) -}}
        {{- fail (printf "Use individual GAIA config keys in extraEnv for %s or supply a JSON object without chart-owned settings" $entry.name) -}}
      {{- end -}}
      {{- if not (hasKey $value $part) -}}{{- $present = false -}}{{- break -}}{{- end -}}
      {{- $value = get $value $part -}}
    {{- end -}}
    {{- if $present -}}
      {{- fail (printf "extraEnv must not override chart-owned environment variable %s through %s" $key $entry.name) -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "gaia-backend.mcpClientEnv" -}}
- name: MCP_ENABLED
  value: "true"
- name: MCP_ENABLE_REMOTE
  value: "true"
- name: MCP_TOOL_ENABLED
  value: "true"
- name: MCP_EXECUTION_MODE
  value: "gateway"
- name: MCP_GATEWAY_URL
  value: {{ .Values.mcpGateway.url | quote }}
- name: MCP_GATEWAY_CA_FILE
  value: "/run/tls/server-ca.pem"
- name: MCP_GATEWAY_CERT_FILE
  value: "/run/tls/backend.pem"
- name: MCP_GATEWAY_KEY_FILE
  value: "/run/tls/backend-key.pem"
{{- range $source, $key := include "gaia-backend.mcpConfigKeys" . | fromYaml }}
- name: {{ $key }}
  value: {{ printf "$(%s)" $source | quote }}
{{- end }}
{{- end -}}
