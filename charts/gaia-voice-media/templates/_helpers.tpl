{{- define "gaia-voice-media.fullname" -}}
{{- default (printf "%s-voice-media" .Release.Name | trunc 52 | trimSuffix "-") .Values.fullnameOverride -}}
{{- end -}}
