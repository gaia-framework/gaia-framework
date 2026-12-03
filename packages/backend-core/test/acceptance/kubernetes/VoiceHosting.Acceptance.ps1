# Extends the existing local harness. Credentials and certificates remain private.
function Initialize-VoiceAcceptance {
  Assert-VoiceAcceptanceScope
  if ($MediaImage -notmatch "^localhost:5000/.+@sha256:[a-f0-9]{64}$") {
    throw "MediaImage must identify a qualified local registry image by digest"
  }
  $namespace = "$NamespacePrefix-voice-acceptance"
  Ensure-Namespace $namespace
  Initialize-VoiceAcceptanceImages $namespace
  Set-EnvironmentSecret $namespace $true
  Apply-Fixture $namespace "distributed-dependencies.yaml"
  Apply-Fixture $namespace "lmstudio-mock.yaml"
  foreach ($deployment in @("gaia-postgres", "gaia-redis", "gaia-azurite", "gaia-acceptance-model")) {
    Wait-Deployment $namespace $deployment 600
  }
  New-VoiceAcceptanceSecrets $namespace
  $valuesPath = New-VoiceAcceptanceValues
  Ensure-HelmDependencies
  return $valuesPath
}

function Invoke-VoiceDistributed {
  Initialize-VoiceAcceptance | Out-Host
  $valuesPath = Join-Path $ReportDirectory "voice-values.json"
  $namespace = "$NamespacePrefix-voice-acceptance"

  Invoke-Checked "helm" (@(
    "upgrade", "--install", "gaia-distributed", $chart,
    "--namespace", $namespace, "--values", $valuesPath,
    "--wait", "--timeout", "15m"
  ) + (Get-HelmImageArguments))
  Test-VoiceDistributed
}

function Assert-VoiceAcceptanceScope {
  if ($Context -ne "docker-desktop" -or $NamespacePrefix -eq "gaia") {
    throw "Voice hosting requires docker-desktop and a run-specific NamespacePrefix"
  }
}

function New-VoiceAcceptanceSecrets([string]$Namespace) {
  $backend = Get-Kubectl @("-n", $Namespace, "get", "secret", "gaia-backend-env", "-o", "json") | ConvertFrom-Json
  # Media receives storage/provider credentials, never signing or initial-owner secrets.
  $allowed = @("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DATABASE_NAME",
    "OPENAI_API_KEY", "BLOB_STORAGE_DELIVERY_SIGNING_KEY", "LOG_LEVEL")
  $mediaLines = @(
    "DATABASE_TYPE=pg", "POSTGRES_DATABASE_URL=gaia-postgres", "POSTGRES_DATABASE_SSL_ENABLED=false",
    "BLOB_STORAGE_ENABLED=true", "BLOB_STORAGE_PROVIDER=azure", "AZURE_STORAGE_MODE=azurite",
    "AZURITE_BLOB_ENDPOINT=http://gaia-azurite:10000/devstoreaccount1",
    "AZURITE_PUBLIC_BLOB_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1",
    "BLOB_STORAGE_BUCKET_NAME=private", "QUEUE_PROVIDER=memory", "REDIS_ENABLED=false"
  )
  foreach ($key in $allowed) {
    $mediaLines += "$key=$(ConvertFrom-SecretValue $backend.data.$key)"
  }
  Apply-SecretFromLines $Namespace "gaia-voice-runtime" $mediaLines
  $auth = Get-Kubectl @("-n", $Namespace, "get", "secret", "gaia-voice-auth", "--ignore-not-found", "-o", "name")
  if (-not $auth) {
    Apply-SecretFromLines $Namespace "gaia-voice-auth" @("VOICE_MEDIA_WORKER_SHARED_SECRET=$(New-SecretText)")
  }
  $tls = Get-Kubectl @("-n", $Namespace, "get", "secret", "gaia-voice-tls", "--ignore-not-found", "-o", "name")
  if ($tls) { return }

  $directory = Join-Path $env:TEMP "gaia-voice-certs-$([guid]::NewGuid().ToString('N'))"
  New-Item -ItemType Directory -Path $directory | Out-Null
  $dns = "*.gaia-distributed-voice-media.$Namespace.svc.cluster.local"
  $script = @"
set -eu
cd /certs
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 7 -subj '/CN=GAIA local acceptance CA'
openssl req -newkey rsa:2048 -nodes -keyout tls.key -out tls.csr -subj '/CN=GAIA local media'
printf 'subjectAltName=DNS:$dns\nextendedKeyUsage=serverAuth\n' > extensions
openssl x509 -req -in tls.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out tls.crt -days 7 -extfile extensions
"@
  [System.IO.File]::WriteAllText((Join-Path $directory "create.sh"), $script.Replace("`r", ""), [System.Text.UTF8Encoding]::new($false))
  Invoke-Checked "docker" @(
    "run", "--rm", "--label", "gaia.acceptance=voice-hosting",
    "--mount", "type=bind,source=$directory,target=/certs",
    "--entrypoint", "sh", $Image, "/certs/create.sh"
  )
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "create", "secret", "tls", "gaia-voice-tls",
    "--cert=$(Join-Path $directory 'tls.crt')", "--key=$(Join-Path $directory 'tls.key')"
  )
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "create", "configmap", "gaia-voice-ca",
    "--from-file=ca.crt=$(Join-Path $directory 'ca.crt')"
  )
  foreach ($file in Get-ChildItem -LiteralPath $directory -File) {
    $temporaryPaths.Add($file.FullName)
  }
}

function New-VoiceAcceptanceValues {
  $output = Join-Path $ReportDirectory "voice-values.json"
  $values = Invoke-Checked "node" @(
    (Join-Path $PSScriptRoot "voice-hosting-values.ts"),
    $MediaImage
  )
  [IO.File]::WriteAllText($output, ($values -join [Environment]::NewLine))
  return $output
}

function Test-VoiceDistributed {
  Assert-VoiceAcceptanceScope
  $namespace = "$NamespacePrefix-voice-acceptance"
  Ensure-Namespace $namespace
  Set-EnvironmentSecret $namespace $true
  Wait-Deployment $namespace "gaia-distributed-gaia-backend" 600
  Wait-Deployment $namespace "gaia-distributed-gaia-backend-worker" 600
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $namespace, "rollout", "status",
    "statefulset/gaia-distributed-voice-media", "--timeout=600s"
  )
  $apis = Get-Pods $namespace "app.kubernetes.io/component=api"
  $workers = Get-Pods $namespace "app.kubernetes.io/component=worker"
  $media = Get-Pods $namespace "app.kubernetes.io/component=voice-media"
  if ($apis.Count -ne 2 -or $workers.Count -ne 2 -or $media.Count -ne 2) {
    throw "Voice acceptance requires two APIs, ordinary workers and media workers"
  }
  Invoke-ApiVerification $namespace $apis[0] $apis[1] "voice-distributed-api"
  Invoke-DistributedRoutingVerification $namespace $apis[0] $apis[1]
  # kubectl treats a Windows drive colon as a remote path; use a local relative path.
  Push-Location $PSScriptRoot
  try {
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "cp",
      "./verify-voice-hosting.ts", "$($apis[0]):/tmp/verify-voice-hosting.ts"
    )
  } finally {
    Pop-Location
  }
  $result = Get-Kubectl @("-n", $namespace, "exec", $apis[0], "--", "node", "/tmp/verify-voice-hosting.ts")
  Write-Utf8NoBom (Join-Path $ReportDirectory "voice-channels.json") @($result)
  Capture-ClusterEvidence $namespace
}

function Initialize-VoiceAcceptanceImages([string]$Namespace) {
  # The Desktop mirror can reject an uncached digest while accepting its local tag.
  # Verify both nodes resolve the expected identity before digest-pinned rollout.
  $containers = @()
  $expected = @{}
  foreach ($entry in @(@{ Name = "backend"; Image = $Image }, @{ Name = "media"; Image = $MediaImage })) {
    $metadata = (& docker image inspect $entry.Image | ConvertFrom-Json)[0]
    if ($LASTEXITCODE -ne 0 -or $entry.Image -notin $metadata.RepoDigests) {
      throw "Acceptance image must exist locally at the requested immutable digest"
    }
    $repository = $entry.Image.Split("@")[0]
    $tag = @($metadata.RepoTags | Where-Object { $_.StartsWith($repository + ":") }) | Select-Object -First 1
    if (-not $tag) { throw "The local mirror preflight requires a run-specific image tag" }
    $containers += @{
      name = $entry.Name; image = $tag; imagePullPolicy = "Always"
      command = @("node", "-e", "setInterval(() => {}, 60000)")
    }
    $expected[$entry.Name] = $entry.Image
  }
  $manifest = @{
    apiVersion = "apps/v1"; kind = "DaemonSet"
    metadata = @{ name = "gaia-voice-image-preflight"; namespace = $Namespace }
    spec = @{
      selector = @{ matchLabels = @{ "app.kubernetes.io/name" = "gaia-voice-image-preflight" } }
      template = @{
        metadata = @{ labels = @{ "app.kubernetes.io/name" = "gaia-voice-image-preflight" } }
        spec = @{
          automountServiceAccountToken = $false
          tolerations = @(@{ operator = "Exists" })
          containers = $containers
        }
      }
    }
  }
  $path = New-AcceptanceTemporaryFile
  $temporaryPaths.Add($path.FullName)
  Write-Utf8NoBom $path.FullName @($manifest | ConvertTo-Json -Depth 12)
  Invoke-Checked $kubectlCommand @("--context", $Context, "apply", "-f", $path.FullName)
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "rollout", "status",
    "daemonset/gaia-voice-image-preflight", "--timeout=300s"
  )
  $pods = Get-Kubectl @("-n", $Namespace, "get", "pods", "-l", "app.kubernetes.io/name=gaia-voice-image-preflight", "-o", "json") | ConvertFrom-Json
  foreach ($pod in $pods.items) {
    foreach ($container in $pod.status.containerStatuses) {
      if ($container.imageID -ne $expected[$container.name]) {
        throw "Image identity changed while preparing the local cluster"
      }
    }
  }
  Write-Utf8NoBom (Join-Path $ReportDirectory "voice-image-identities.json") @($expected | ConvertTo-Json)
  Invoke-Checked $kubectlCommand @("--context", $Context, "-n", $Namespace, "delete", "daemonset", "gaia-voice-image-preflight")
}


# Reuse the ordinary Run recovery checks in the isolated voice installation.
# This stage uses the local model fixture, not a live provider or physical audio.
function Test-VoiceHostingRecovery {
  Assert-VoiceAcceptanceScope
  $namespace = "$NamespacePrefix-voice-acceptance"
  Set-EnvironmentSecret $namespace $true
  $apis = Get-Pods $namespace "app.kubernetes.io/component=api"
  Test-WorkerRecovery $namespace $apis[0]
  Test-RollingRestart $namespace

  $before = Get-Kubectl @("-n", $namespace, "get", "pvc", "-o", "json") | ConvertFrom-Json
  $media = Get-Pods $namespace "app.kubernetes.io/component=voice-media"
  $marker = "acceptance-retention-$([guid]::NewGuid().ToString('N'))"
  foreach ($pod in $media) {
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "exec", $pod, "-c", "voice-worker", "--",
      "node", "-e", "require('fs').writeFileSync('/var/lib/gaia-voice/$marker', '$pod')"
    )
  }
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $namespace, "rollout", "restart",
    "statefulset/gaia-distributed-voice-media"
  )
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $namespace, "rollout", "status",
    "statefulset/gaia-distributed-voice-media", "--timeout=600s"
  )
  foreach ($pod in $media) {
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "exec", $pod, "-c", "voice-worker", "--",
      "node", "-e", "const f='/var/lib/gaia-voice/$marker';require('assert').equal(require('fs').readFileSync(f,'utf8'),'$pod');require('fs').unlinkSync(f)"
    )
  }
  $after = Get-Kubectl @("-n", $namespace, "get", "pvc", "-o", "json") | ConvertFrom-Json
  $identities = @($before.items | ForEach-Object { "$($_.metadata.name):$($_.metadata.uid):$($_.spec.volumeName)" } | Sort-Object)
  $current = @($after.items | ForEach-Object { "$($_.metadata.name):$($_.metadata.uid):$($_.spec.volumeName)" } | Sort-Object)
  if (Compare-Object $identities $current) { throw "Voice rollout changed existing PVC identity" }
  [ordered]@{
    status = "passed"
    context = $Context
    namespace = $namespace
    persistentVolumes = $identities
    sentinelRetained = $true
    activeWork = "Existing local-model Run recovery check"
    scope = "Local Kubernetes rolling restart; no Argo or provider-call claim"
  } | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 (Join-Path $ReportDirectory "voice-rollout-retention.json")
  Test-VoiceDistributed
}
