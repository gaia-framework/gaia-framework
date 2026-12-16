{{/* Optional deployment-owned policy. Keep existing configuration untouched
     unless the operator supplies an explicit delegation block. */}}
{{- define "gaia-backend.delegationEnvironment" -}}
{{- with .Values.delegation }}
{{- $defaults := dict "mode" "" "workflows" false "reminders" false "selectedReminders" false "context" false "drafts" false "releases" false "releaseActions" "none" "resolverImage" "disabled" "dailyChangeLimit" 20 "suspendWrites" false }}
{{- range $key, $_ := . }}
{{- if not (hasKey $defaults $key) }}
{{- fail (printf "Unknown delegation setting %s" $key) }}
{{- end }}
{{- end }}
{{- $settings := mergeOverwrite $defaults . }}
{{- if not (has $settings.mode (list "off" "observe" "prepare" "execute")) }}
{{- fail "delegation.mode must be off, observe, prepare or execute" }}
{{- end }}
{{- if not (regexMatch "^(0|[1-9][0-9]{0,2}|1000)$" (toString $settings.dailyChangeLimit)) }}
{{- fail "delegation.dailyChangeLimit must be an integer from 0 through 1000" }}
{{- end }}
{{- if not (regexMatch "^(disabled|([a-z0-9][a-z0-9._:/-]{0,240}@)?sha256:[a-f0-9]{64})$" (toString $settings.resolverImage)) }}
{{- fail "delegation.resolverImage must be disabled or an immutable SHA-256 image" }}
{{- end }}
{{- if ne $settings.releaseActions "none" }}
{{- range $entry := splitList "," $settings.releaseActions }}
{{- if not (has (trim $entry) (list "branch" "apply-patch" "merge" "rerun" "publish" "dispatch" "tag" "draft-release")) }}
{{- fail "delegation.releaseActions must list supported actions, separated by commas" }}
{{- end }}
{{- end }}
{{- end }}
{{- range $key, $value := $settings }}
{{- if and (not (has $key (list "mode" "dailyChangeLimit" "releaseActions" "resolverImage"))) (not (kindIs "bool" $value)) }}
{{- fail (printf "delegation.%s must be a boolean" $key) }}
{{- end }}
- name: GAIA_CONFIG_delegation_{{ $key }}
  value: {{ $value | quote }}
{{- end }}
{{- end }}
{{- end -}}
