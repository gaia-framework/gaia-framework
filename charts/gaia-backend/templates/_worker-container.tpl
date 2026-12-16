{{/* Shared worker entrypoint, configuration and health probes for both pod layouts. */}}
{{- define "gaia-backend.workerContainer" -}}
{{- $roles := .roles -}}
{{- $group := .group -}}
{{- $pod := .pod -}}
{{- $mcpCaller := .mcpCaller -}}
{{- with .root -}}
- name: worker
  {{- include "gaia-backend.containerBase" . | nindent 2 }}
  {{- include "gaia-backend.componentEnvFrom" (dict "root" . "component" "worker") | nindent 2 }}
  {{- include "gaia-backend.entrypoint" .Values.workers.combined | nindent 2 }}
  ports:
    - name: health
      containerPort: {{ .Values.workers.combined.healthPort }}
      protocol: TCP
  env:
    - name: NODE_ENV
      value: {{ .Values.nodeEnv | quote }}
    - name: GAIA_DEPLOYMENT_MODE
      value: {{ ternary "distributed" "standalone" .Values.distributed.enabled | quote }}
    - name: GAIA_PROCESS_ROLE
      value: "worker"
    {{- if (default dict .Values.workers.maintenance).enabled }}
    - name: MAINTENANCE_ENABLED
      value: "false"
    {{- end }}
    - name: {{ ternary "GAIA_INSTANCE_ID" "GAIA_WORKER_POD_UID" .Values.distributed.enabled }}
      valueFrom:
        fieldRef:
          fieldPath: metadata.uid
    {{- if not .Values.distributed.enabled }}
    - name: GAIA_INSTANCE_ID
      value: "$(GAIA_WORKER_POD_UID)-worker"
    {{- end }}
    {{- with $roles }}
    - name: GAIA_WORKER_ROLES
      value: {{ join "," . | quote }}
    {{- end }}
    - name: GAIA_WORKER_HEALTH_PORT
      value: {{ .Values.workers.combined.healthPort | quote }}
    - name: GAIA_DRAIN_FILE_PATH
      value: {{ .Values.drain.filePath | quote }}
    - name: DATABASE_MIGRATIONS_MODE
      value: {{ ternary "validate" "auto" (or .Values.migrations.job.enabled (not .Values.distributed.enabled)) | quote }}
    {{- include "gaia-backend.voiceEnvironment" . | nindent 4 }}
    {{- include "gaia-backend.delegationEnvironment" . | nindent 4 }}
    {{- include "gaia-backend.workflowEnvironment" (dict "workflows" .Values.workflows "connects" (or (empty $roles) (has "scheduler" $roles))) | nindent 4 }}
    {{- if $mcpCaller }}
    {{- include "gaia-backend.mcpClientEnv" . | nindent 4 }}
    {{- else if .Values.mcpGateway.enabled }}
    - {name: MCP_ENABLED, value: "false"}
    - {name: GAIA_CONFIG_mcp_enabled, value: "false"}
    {{- end }}
    {{- with .Values.extraEnv }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
  {{- if .Values.drain.enabled }}
  lifecycle:
    preStop:
      exec:
        command:
          - /bin/sh
          - -c
          - 'touch -- "$GAIA_DRAIN_FILE_PATH" && sleep "$1"'
          - gaia-drain
          - {{ int .Values.drain.preStopDelaySeconds | quote }}
  {{- end }}
  startupProbe:
    httpGet:
      path: /health/live
      port: health
    failureThreshold: 30
    periodSeconds: 5
  readinessProbe:
    httpGet:
      path: /health/ready
      port: health
    periodSeconds: 5
  livenessProbe:
    httpGet:
      path: /health/live
      port: health
    periodSeconds: 10
  resources:
    {{- toYaml (dig "resources" .Values.workers.combined.resources $group) | nindent 4 }}
  {{- include "gaia-backend.volumeMounts" $pod | nindent 2 }}
{{- end }}
{{- end }}
