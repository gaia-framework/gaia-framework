{{/*
Expand the name of the chart.
*/}}
{{- define "gaia-backend.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
We truncate at 63 chars because some Kubernetes name fields are limited to this (by the DNS naming spec).
If release name contains chart name it will be used as a full name.
*/}}
{{- define "gaia-backend.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "gaia-backend.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "gaia-backend.labels" -}}
helm.sh/chart: {{ include "gaia-backend.chart" . }}
{{ include "gaia-backend.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "gaia-backend.selectorLabels" -}}
app.kubernetes.io/name: {{ include "gaia-backend.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "gaia-backend.apiSelectorLabels" -}}
{{ include "gaia-backend.selectorLabels" . }}
app.kubernetes.io/component: api
{{- end }}

{{/* The first declared service port is GAIA's canonical HTTP port. */}}
{{- define "gaia-backend.primaryServicePort" -}}
{{- if not .Values.service.ports -}}
{{- fail "service.ports must contain at least one port" -}}
{{- end -}}
{{- (index .Values.service.ports 0).port -}}
{{- end }}

{{- define "gaia-backend.podSpec" -}}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
automountServiceAccountToken: {{ .Values.automountServiceAccountToken }}
serviceAccountName: {{ default (include "gaia-backend.serviceAccountName" .) .dedicatedServiceAccountName }}
{{- with .Values.podSecurityContext }}
securityContext:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
dnsPolicy: {{ .Values.dnsPolicy }}
{{- with .Values.dnsConfig }}
dnsConfig:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.hostAliases }}
hostAliases:
  {{- toYaml . | nindent 2 }}
{{- end }}
enableServiceLinks: {{ .Values.enableServiceLinks }}
{{- end }}

{{- define "gaia-backend.scheduling" -}}
{{- $root := .root -}}
{{- $component := .component -}}
{{- with $root.Values.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- else }}
affinity:
  podAntiAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        podAffinityTerm:
          topologyKey: kubernetes.io/hostname
          labelSelector:
            matchLabels:
              app.kubernetes.io/name: {{ include "gaia-backend.name" $root }}
              app.kubernetes.io/instance: {{ $root.Release.Name }}
              app.kubernetes.io/component: {{ $component }}
              {{- with .workerGroup }}
              gaia-worker-group: {{ . | quote }}
              {{- end }}
{{- end }}
{{- with $root.Values.topologySpreadConstraints }}
topologySpreadConstraints:
  {{- toYaml . | nindent 2 }}
{{- else }}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: {{ $root.Values.topologySpreadWhenUnsatisfiable }}
    labelSelector:
      matchLabels:
        app.kubernetes.io/name: {{ include "gaia-backend.name" $root }}
        app.kubernetes.io/instance: {{ $root.Release.Name }}
        app.kubernetes.io/component: {{ $component }}
        {{- with .workerGroup }}
        gaia-worker-group: {{ . | quote }}
        {{- end }}
{{- end }}
{{- end }}

{{- define "gaia-backend.containerBase" -}}
{{- if .Values.image.digest }}
image: "{{ .Values.image.repository }}@{{ .Values.image.digest }}"
{{- else }}
image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
{{- end }}
imagePullPolicy: {{ .Values.image.pullPolicy }}
{{- with .Values.securityContext }}
securityContext:
  {{- toYaml . | nindent 2 }}
{{- end }}
terminationMessagePath: {{ .Values.terminationMessagePath | quote }}
terminationMessagePolicy: {{ .Values.terminationMessagePolicy | quote }}
{{- end }}

{{- define "gaia-backend.componentEnvFrom" -}}
{{- $root := .root -}}
{{- $component := .component -}}
{{- $commonSecret := $root.Values.envSecretName | default "" -}}
{{- $componentSecret := index $root.Values.componentEnvSecretNames $component | default "" -}}
{{- if or $commonSecret $componentSecret }}
envFrom:
  {{- if $commonSecret }}
  - secretRef:
      name: {{ $commonSecret }}
  {{- end }}
  {{- if and $componentSecret (ne $componentSecret $commonSecret) }}
  - secretRef:
      name: {{ $componentSecret }}
  {{- end }}
{{- end }}
{{- end }}

{{- define "gaia-backend.volumeMounts" -}}
{{- $mounts := concat (default list .Values.volumeMounts) (default list .dedicatedVolumeMounts) }}
{{- $controller := and .workspaceController (default dict .Values.workspacePoolController).enabled }}
{{- if or .mcpCaller $mounts .Values.csi.enabled .Values.runtimeConfig.enabled $controller }}
volumeMounts:
  {{- if $controller }}
  - name: gaia-workspace-controller
    mountPath: /var/run/gaia-kubernetes
    readOnly: true
  {{- end }}
  {{- if .mcpCaller }}
  - name: mcp-client-tls
    mountPath: /run/tls
    readOnly: true
  {{- end }}
  {{- with $mounts }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
  {{- if .Values.runtimeConfig.enabled }}
  - name: gaia-runtime-config
    mountPath: {{ .Values.runtimeConfig.mountPath | quote }}
    subPath: {{ .Values.runtimeConfig.key | quote }}
    readOnly: true
  {{- end }}
  {{- if .Values.csi.enabled }}
  - name: {{ .Values.csi.volumeName }}
    mountPath: {{ .Values.csi.mountPath }}
    readOnly: true
  {{- end }}
{{- end }}
{{- end }}

{{- define "gaia-backend.volumes" -}}
{{- $volumes := concat (default list .Values.volumes) (default list .dedicatedVolumes) }}
{{- $controller := and .workspaceController (default dict .Values.workspacePoolController).enabled }}
{{- if or .mcpCaller $volumes .Values.csi.enabled .Values.runtimeConfig.enabled $controller }}
volumes:
  {{- if $controller }}
  - name: gaia-workspace-controller
    projected:
      sources:
        - serviceAccountToken:
            path: token
            expirationSeconds: 3600
        - configMap:
            name: kube-root-ca.crt
            items:
              - key: ca.crt
                path: ca.crt
  {{- end }}
  {{- if .mcpCaller }}
  - name: mcp-client-tls
    secret:
      secretName: {{ required "mcpGateway.existingClientSecret is required" .Values.mcpGateway.existingClientSecret | quote }}
      defaultMode: 0440
      items:
        - {key: server-ca.pem, path: server-ca.pem}
        - {key: backend.pem, path: backend.pem}
        - {key: backend-key.pem, path: backend-key.pem}
  {{- end }}
  {{- with $volumes }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
  {{- if .Values.runtimeConfig.enabled }}
  - name: gaia-runtime-config
    configMap:
      name: {{ .Values.runtimeConfig.existingConfigMap | quote }}
      items:
        - key: {{ .Values.runtimeConfig.key | quote }}
          path: {{ .Values.runtimeConfig.key | quote }}
  {{- end }}
  {{- if .Values.csi.enabled }}
  - name: {{ .Values.csi.volumeName }}
    csi:
      driver: secrets-store.csi.k8s.io
      readOnly: true
      volumeAttributes:
        secretProviderClass: {{ .Values.csi.secretProviderClass | quote }}
  {{- end }}
{{- end }}
{{- end }}

{{- define "gaia-backend.validateDeploymentProfile" -}}
{{- include "gaia-backend.validateVoice" . -}}
{{- if and (default dict .Values.workspacePoolController).enabled (or .Values.automountServiceAccountToken (eq (include "gaia-backend.serviceAccountName" .) "default")) -}}
{{- fail "workspacePoolController requires a dedicated serviceAccount.name and automountServiceAccountToken=false" -}}
{{- end -}}
{{- $distributed := .Values.distributed.enabled -}}
{{- $imageDigest := .Values.image.digest | default "" -}}
{{- $imageTag := .Values.image.tag | default "" -}}
{{- $fullGitCommitTag := regexMatch "^[0-9a-fA-F]{40}$" $imageTag -}}
{{- $semanticVersionTag := regexMatch "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?$" $imageTag -}}
{{- if and .Values.workers.groups (or (not $distributed) (not .Values.workers.combined.enabled)) -}}
{{- fail "workers.groups requires the distributed profile and workers.combined.enabled=true" -}}
{{- end -}}
{{- if and $distributed (not .Values.workers.combined.enabled) -}}
{{- fail "distributed.enabled requires workers.combined.enabled=true" -}}
{{- end -}}
{{- if and .Values.workers.combined.enabled (not $distributed) -}}
{{- if ne (int .Values.workers.combined.replicaCount) 1 -}}
{{- fail "a standalone worker shares the single API pod and requires workers.combined.replicaCount=1" -}}
{{- end -}}
{{- if eq (int .Values.workers.combined.healthPort) (int .Values.service.containerPort) -}}
{{- fail "the standalone worker health port must differ from the API port" -}}
{{- end -}}
{{- end -}}
{{- $maintenance := .Values.workers.maintenance | default dict -}}
{{- if $maintenance.enabled -}}
{{- if not $distributed -}}
{{- fail "workers.maintenance.enabled requires distributed.enabled=true" -}}
{{- end -}}
{{- $account := required "workers.maintenance.serviceAccountName must name an existing dedicated service account" $maintenance.serviceAccountName -}}
{{- if or (eq $account "default") (eq $account (include "gaia-backend.serviceAccountName" .)) -}}
{{- fail "workers.maintenance.serviceAccountName must name a non-default service account that differs from the shared service account" -}}
{{- end -}}
{{- range .Values.extraEnv -}}
{{- if eq .name "MAINTENANCE_ENABLED" -}}
{{- fail "workers.maintenance.enabled sets MAINTENANCE_ENABLED separately on each worker; remove it from extraEnv" -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and (not $distributed) (ne (int .Values.replicaCount) 1) -}}
{{- fail "standalone deployments require replicaCount=1; use distributed.enabled=true for multiple replicas" -}}
{{- end -}}
{{- if and (not $distributed) .Values.autoscaling.enabled -}}
{{- fail "standalone deployments do not support autoscaling; use distributed.enabled=true for HPA" -}}
{{- end -}}
{{- if and $imageDigest (not (regexMatch "^sha256:[0-9a-fA-F]{64}$" $imageDigest)) -}}
{{- fail "image.digest must be a sha256 digest with 64 hexadecimal characters" -}}
{{- end -}}
{{- if and $distributed (not $imageDigest) (not (or $fullGitCommitTag $semanticVersionTag)) -}}
{{- fail "distributed deployments require image.digest, a full 40-character Git commit image.tag, or an immutable semantic-version image.tag" -}}
{{- end -}}
{{- end }}

{{- define "gaia-backend.validateRuntimeConfig" -}}
{{- if .Values.runtimeConfig.enabled }}
{{- if not .Values.runtimeConfig.existingConfigMap }}
{{- fail "runtimeConfig.enabled requires runtimeConfig.existingConfigMap" }}
{{- end }}
{{- if not .Values.runtimeConfig.key }}
{{- fail "runtimeConfig.enabled requires runtimeConfig.key" }}
{{- end }}
{{- if not .Values.runtimeConfig.mountPath }}
{{- fail "runtimeConfig.enabled requires runtimeConfig.mountPath" }}
{{- end }}
{{- end }}
{{- $reservedEnvironmentNames := list "NODE_ENV" "GAIA_DEPLOYMENT_MODE" "GAIA_PROCESS_ROLE" "GAIA_INSTANCE_ID" "GAIA_DRAIN_FILE_PATH" "DATABASE_MIGRATIONS_MODE" "GAIA_WORKER_ROLES" }}
{{- if and .Values.workers.combined.enabled (not .Values.distributed.enabled) }}
{{- $reservedEnvironmentNames = concat $reservedEnvironmentNames (list "GAIA_WORKER_POD_UID" "GAIA_WORKER_HEALTH_PORT") }}
{{- end }}
{{- if or .Values.voice.enabled .Values.voiceMedia.enabled }}
{{- $reservedEnvironmentNames = concat $reservedEnvironmentNames (list "GAIA_CONFIG_ai_speech_live_enabled" "GAIA_CONFIG_voiceMedia_worker_mode" "GAIA_CONFIG_voiceMedia_worker_endpoints" "GAIA_CONFIG_voiceMedia_worker_sharedSecret") }}
{{- end }}
{{- if .Values.mcpGateway.enabled }}
{{- if not .Values.podSecurityContext.fsGroup }}{{ fail "mcpGateway requires a nonzero podSecurityContext.fsGroup for the client key" }}{{ end }}
{{- $reservedEnvironmentNames = concat $reservedEnvironmentNames (keys (include "gaia-backend.mcpConfigKeys" . | fromYaml)) }}
{{- end }}
{{- $seenEnvironmentNames := dict }}
{{- range .Values.extraEnv }}
{{- $environmentName := required "extraEnv entries require a name" .name }}
{{- if and $.Values.mcpGateway.enabled (hasPrefix "GAIA_CONFIG_" $environmentName) }}
{{- include "gaia-backend.validateMcpConfigOverride" (dict "entry" . "keys" (include "gaia-backend.mcpConfigKeys" $ | fromYaml)) }}
{{- end }}
{{- if and $.Values.delegation (regexMatch "^GAIA_CONFIG_delegation([._]|$)|^DELEGATION_" $environmentName) (ne $environmentName "DELEGATION_TOOL_ENABLED") }}
{{- fail (printf "extraEnv must not duplicate delegation policy through %s" $environmentName) }}
{{- end }}
{{- if has $environmentName $reservedEnvironmentNames }}
{{- fail (printf "extraEnv must not override chart-owned environment variable %s" $environmentName) }}
{{- end }}
{{- if hasKey $seenEnvironmentNames $environmentName }}
{{- fail (printf "extraEnv contains duplicate environment variable %s" $environmentName) }}
{{- end }}
{{- $_ := set $seenEnvironmentNames $environmentName true }}
{{- end }}
{{- end }}

{{/*
Create the name of the service account to use
*/}}
{{- define "gaia-backend.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "gaia-backend.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/* Empty fields inherit the image defaults. Commands and arguments are argv arrays. */}}
{{- define "gaia-backend.entrypoint" -}}
{{- with .workingDir }}
workingDir: {{ . | quote }}
{{- end }}
{{- with .command }}
command: {{ . | mustToJson }}
{{- end }}
{{- with .args }}
args: {{ . | mustToJson }}
{{- end }}
{{- end }}
