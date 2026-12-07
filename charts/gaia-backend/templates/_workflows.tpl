{{- define "gaia-backend.workflowEnvironment" -}}
{{- with .workflows }}
{{- $settings := . }}
{{- if not (has $settings.defaultProfile (list "native" "temporal-cloud" "temporal-self-hosted")) }}
{{- fail "workflows.defaultProfile must be native, temporal-self-hosted or temporal-cloud" }}
{{- end }}
{{- if and (eq $settings.defaultProfile "temporal-cloud") (not $settings.temporalCloud.enabled) }}
{{- fail "The default Temporal Cloud profile must be enabled" }}
{{- end }}
{{- if and (eq $settings.defaultProfile "temporal-self-hosted") (not $settings.temporalSelfHosted.enabled) }}
{{- fail "The default self-hosted Temporal profile must be enabled" }}
{{- end }}
{{- if or $settings.temporalSelfHosted.enabled $settings.temporalCloud.enabled (ne $settings.defaultProfile "native") }}
- name: WORKFLOWS_DEFAULT_PROFILE
  value: {{ $settings.defaultProfile | quote }}
{{- range $key, $profile := dict "SELF_HOSTED" $settings.temporalSelfHosted "CLOUD" $settings.temporalCloud }}
{{- if $profile.enabled }}
{{- $prefix := ternary "WORKFLOWS_TEMPORAL_CLOUD" "WORKFLOWS_TEMPORAL" (eq $key "CLOUD") }}
- name: WORKFLOWS_TEMPORAL_{{ $key }}_ENABLED
  value: "true"
- name: {{ $prefix }}_ADDRESS
  value: {{ required "Enabled Temporal profiles require an address" $profile.address | quote }}
- name: {{ $prefix }}_NAMESPACE
  value: {{ required "Enabled Temporal profiles require a namespace" $profile.namespace | quote }}
- name: {{ $prefix }}_TASK_QUEUE
  value: {{ $profile.taskQueue | quote }}
{{- with $profile.admissionBuild }}
- name: {{ $prefix }}_ADMISSION_BUILD
  value: {{ . | quote }}
{{- end }}
{{- if and $.connects $profile.workerBuild }}
- name: {{ $prefix }}_WORKER_BUILD
  value: {{ $profile.workerBuild | quote }}
{{- end }}
{{- if $profile.draining }}
- name: {{ $prefix }}_DRAINING
  value: "true"
{{- end }}
{{- if eq $key "SELF_HOSTED" }}
- name: WORKFLOWS_TEMPORAL_TLS
  value: {{ $profile.tls | quote }}
{{- end }}
{{- with (and $.connects $profile.apiKeySecret) }}
- name: {{ $prefix }}_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ required "Temporal apiKeySecret needs a Secret name" .name | quote }}
      key: {{ required "Temporal apiKeySecret needs a Secret key" .key | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}
