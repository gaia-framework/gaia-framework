{{- define "gaia-backend.validateVoice" -}}
{{- $enabled := or .Values.voice.enabled .Values.voiceMedia.enabled -}}
{{- $mode := ternary "external" .Values.voice.mode .Values.voiceMedia.enabled -}}
{{- if and $enabled (not (has $mode (list "inline" "supervised" "external"))) -}}
{{- fail "voice.mode must be inline, supervised or external" -}}
{{- end -}}
{{- if and $enabled .Values.distributed.enabled (ne $mode "external") -}}
{{- fail "Distributed voice requires external media workers" -}}
{{- end -}}
{{- if .Values.voiceMedia.enabled -}}
{{- $_ := required "voiceMedia.auth.existingSecret is required for API/media authentication" .Values.voiceMedia.auth.existingSecret -}}
{{- $_ := required "voiceMedia.existingSecret must name a media-only credentials Secret" .Values.voiceMedia.existingSecret -}}
{{- if or (eq .Values.voiceMedia.existingSecret .Values.componentEnvSecretNames.api) (eq .Values.voiceMedia.existingSecret .Values.componentEnvSecretNames.migration) -}}
{{- fail "Media credentials must not reuse API or migration component Secrets" -}}
{{- end -}}
{{- else if and $enabled (eq $mode "external") -}}
{{- if empty .Values.voice.endpoints -}}{{- fail "External voice requires voice.endpoints" -}}{{- end -}}
{{- $_ := required "External voice requires voice.authSecretName" .Values.voice.authSecretName -}}
{{- end -}}
{{- $authSecret := ternary .Values.voiceMedia.auth.existingSecret .Values.voice.authSecretName .Values.voiceMedia.enabled -}}
{{- if and $enabled (eq $mode "external") .Values.migrations.job.enabled (or (eq $authSecret .Values.envSecretName) (eq $authSecret .Values.componentEnvSecretNames.migration)) -}}
{{- fail "Voice authentication Secret must not be imported by migration Jobs" -}}
{{- end -}}
{{- end -}}

{{- define "gaia-backend.voiceEndpoints" -}}
{{- if .Values.voiceMedia.enabled -}}
{{- $name := include "gaia-voice-media.fullname" .Subcharts.voiceMedia -}}
{{- $endpoints := list -}}
{{- range $index := until (int .Values.voiceMedia.replicas) -}}
{{- $endpoints = append $endpoints (printf "wss://%s-%d.%s.%s.svc.%s:9443" $name $index $name $.Release.Namespace $.Values.voiceMedia.clusterDomain) -}}
{{- end -}}
{{- toJson $endpoints -}}
{{- else -}}
{{- toJson .Values.voice.endpoints -}}
{{- end -}}
{{- end -}}

{{- define "gaia-backend.voiceEnvironment" -}}
{{- if or .Values.voice.enabled .Values.voiceMedia.enabled }}
- name: GAIA_CONFIG_ai_speech_live_enabled
  value: "true"
- name: GAIA_CONFIG_voiceMedia_worker_mode
  value: {{ ternary "external" .Values.voice.mode .Values.voiceMedia.enabled | quote }}
{{- if or .Values.voiceMedia.enabled (eq .Values.voice.mode "external") }}
- name: GAIA_CONFIG_voiceMedia_worker_endpoints
  value: {{ include "gaia-backend.voiceEndpoints" . | quote }}
- name: GAIA_CONFIG_voiceMedia_worker_sharedSecret
  valueFrom:
    secretKeyRef:
      name: {{ ternary .Values.voiceMedia.auth.existingSecret .Values.voice.authSecretName .Values.voiceMedia.enabled | quote }}
      key: {{ ternary .Values.voiceMedia.auth.key .Values.voice.authSecretKey .Values.voiceMedia.enabled | quote }}
{{- end }}
{{- end }}
{{- end -}}
