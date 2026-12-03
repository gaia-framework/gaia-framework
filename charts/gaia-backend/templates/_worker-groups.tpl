{{/* Resolve exactly one owner for each combined-host role. An empty group name preserves the legacy Deployment. */}}
{{- define "gaia-backend.workerGroups" -}}
{{- $roles := list "runs" "scheduler" "user-events" "webhooks" "maintenance" "memory-indexing" "embedding-indexing" "conversation-recall-indexing" "code-review" "device-events" "device-liveness" "realtime-media" -}}
{{- $groups := .Values.workers.groups -}}
{{- if kindIs "invalid" $groups -}}
  {{- $groups = dict -}}
{{- end -}}
{{- $resolved := dict -}}
{{- $owners := dict -}}
{{- $remaining := "" -}}
{{- if not (kindIs "map" $groups) -}}
  {{- fail "workers.groups must be a map of group names to settings" -}}
{{- end -}}
{{- range $name, $group := $groups -}}
  {{- if or (gt (len $name) 63) (not (regexMatch "^[a-z0-9]([-a-z0-9]*[a-z0-9])?$" $name)) -}}
    {{- fail (printf "Invalid worker group name %q" $name) -}}
  {{- end -}}
  {{- if not (kindIs "map" $group) -}}
    {{- fail (printf "Worker group %s must be a map" $name) -}}
  {{- end -}}
  {{- range $key := keys $group -}}
    {{- if not (has $key (list "roles" "resources" "replicaCount")) -}}
      {{- fail (printf "Unknown workers.groups.%s setting %s" $name $key) -}}
    {{- end -}}
  {{- end -}}
  {{- $replicas := dig "replicaCount" $.Values.workers.combined.replicaCount $group -}}
  {{- if not (regexMatch "^[1-9][0-9]*$" (toString $replicas)) -}}
    {{- fail (printf "Worker group %s requires positive replicaCount" $name) -}}
  {{- end -}}
  {{- if or (not (kindIs "slice" $group.roles)) (empty $group.roles) -}}
    {{- fail (printf "Worker group %s needs a nonempty roles list" $name) -}}
  {{- end -}}
  {{- if and (hasKey $group "resources") (not (kindIs "map" $group.resources)) -}}
    {{- fail (printf "Worker group %s resources must be a map" $name) -}}
  {{- end -}}
  {{- range $role := $group.roles -}}
    {{- if not (kindIs "string" $role) -}}
      {{- fail "Worker roles must be strings" -}}
    {{- end -}}
    {{- if eq $role "remaining" -}}
      {{- if or $remaining (ne (len $group.roles) 1) -}}
        {{- fail "Use remaining alone in a single worker group" -}}
      {{- end -}}
      {{- $remaining = $name -}}
    {{- else -}}
      {{- if not (has $role $roles) -}}
        {{- fail (printf "Unknown worker role %v in group %s" $role $name) -}}
      {{- end -}}
      {{- if hasKey $owners $role -}}
        {{- fail (printf "Worker role %s assigned multiple times" $role) -}}
      {{- end -}}
      {{- $_ := set $owners $role $name -}}
    {{- end -}}
  {{- end -}}
  {{- $_ := set $resolved $name $group.roles -}}
{{- end -}}
{{- if empty $groups -}}
  {{- $_ := set $resolved "" (list) -}}
{{- else -}}
  {{- $unassigned := list -}}
  {{- range $roles -}}
    {{- if not (hasKey $owners .) -}}
      {{- $unassigned = append $unassigned . -}}
    {{- end -}}
  {{- end -}}
  {{- if $remaining -}}
    {{- if empty $unassigned -}}
      {{- fail "The remaining worker group has no roles" -}}
    {{- end -}}
    {{- $_ := set $resolved $remaining $unassigned -}}
  {{- else if $unassigned -}}
    {{- fail (printf "Unassigned worker roles: %s" (join ", " $unassigned)) -}}
  {{- end -}}
{{- end -}}
{{- toJson $resolved -}}
{{- end -}}
