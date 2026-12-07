[CmdletBinding()]
param(
  [ValidateSet("Preflight", "StandaloneRaw", "StandaloneHelm", "StandaloneCombined", "DistributedHelm", "DistributedFaults", "VoicePrepare", "VoiceDistributed", "VoiceVerify", "VoiceFaults", "VoiceLiveUpgrade", "All")]
  [string]$Stage = "All",
  [string]$Image = "",
  [string]$MediaImage = "",
  [string]$LiveCredentialFile = "",
  [string]$MicrophoneFixture = "",
  [switch]$LiveKitCloud,
  [ValidateSet("Always", "IfNotPresent", "Never")]
  [string]$ImagePullPolicy = "IfNotPresent",
  [ValidateSet("info", "debug")]
  [string]$LogLevel = "info",
  [string]$KubectlExecutable = "",
  [string]$Context = "docker-desktop",
  [ValidatePattern("^[a-z][a-z0-9-]{0,27}[a-z0-9]$")]
  [string]$NamespacePrefix = "gaia",
  [bool]$CleanupStandalone = $true,
  [bool]$KeepDistributed = $true,
  [string]$ReportDirectory = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..\..\..")).Path
if (-not $Image) {
  $sourceCommit = (& git -C $root rev-parse HEAD).Trim()
  if ($LASTEXITCODE -ne 0 -or $sourceCommit -notmatch "^[0-9a-fA-F]{40}$") {
    throw "Could not derive an immutable image tag from the source commit"
  }
  $Image = "gaiaframework-backend:$sourceCommit"
}
$chart = Join-Path $root "charts\gaia-backend"
$fixtures = Join-Path $PSScriptRoot "fixtures"
$verifier = Join-Path $PSScriptRoot "verify-api.ts"
$routingVerifier = Join-Path $PSScriptRoot "verify-distributed-routing.ts"
$mediaVerifier = Join-Path $PSScriptRoot "verify-distributed-media.ts"
$rateLimitVerifier = Join-Path $PSScriptRoot "verify-rate-limit.ts"
$workerRecoveryVerifier = Join-Path $PSScriptRoot "verify-worker-recovery.ts"
$loadGenerator = Join-Path $PSScriptRoot "load-api.ts"
$temporaryPaths = [System.Collections.Generic.List[string]]::new()
$portForwardProcesses = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$ownerEmail = "gaia-acceptance@example.invalid"
$ownerPassword = "Gaia!$([guid]::NewGuid().ToString('N'))"
$startedAt = Get-Date
$kubectlCommand = ""

function New-AcceptanceTemporaryFile {
  $path = [System.IO.Path]::GetTempFileName()
  return Get-Item -LiteralPath $path
}

function Invoke-Main {
  if (-not $script:ReportDirectory) {
    $runDirectory = "$($startedAt.ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))-$($Stage.ToLowerInvariant())"
    $script:ReportDirectory = Join-Path $root "out\kubernetes-acceptance\$runDirectory"
  } elseif ((Test-Path -LiteralPath $ReportDirectory) -and (Get-ChildItem -LiteralPath $ReportDirectory -Force | Select-Object -First 1)) {
    throw "ReportDirectory must be empty so acceptance evidence cannot mix runs"
  }
  New-Item -ItemType Directory -Force -Path $ReportDirectory | Out-Null

  try {
    $script:kubectlCommand = Resolve-Kubectl
    Assert-Tool "helm"
    Assert-Tool "docker"
    Assert-Tool "node"
    Assert-Cluster

    if ($Stage -in @("Preflight", "All")) {
      Test-ImageAvailability
    }
    if ($Stage -in @("StandaloneRaw", "All")) {
      Invoke-StandaloneRaw
    }
    if ($Stage -in @("StandaloneHelm", "All")) {
      Invoke-StandaloneHelm
    }
    if ($Stage -in @("StandaloneCombined", "All")) {
      Invoke-StandaloneCombined
    }
    if ($Stage -in @("DistributedHelm", "All")) {
      Invoke-DistributedHelm
    }
    # DistributedHelm already runs the full fault suite before optional cleanup.
    if ($Stage -eq "DistributedFaults") {
      Invoke-DistributedFaults
    }

    if ($Stage -eq "VoiceDistributed") {
      Invoke-VoiceDistributed
    }
    if ($Stage -eq "VoiceLiveUpgrade") {
      Assert-VoiceAcceptanceScope
      if (-not (Test-Path -LiteralPath $LiveCredentialFile) -or -not (Test-Path -LiteralPath $MicrophoneFixture)) {
        throw "VoiceLiveUpgrade requires LiveCredentialFile and MicrophoneFixture"
      }
      $liveArguments = @(
        "--expose-gc", "--import", "tsx",
        (Join-Path $root "packages/backend-core/test/acceptance/kubernetes/voice/VoiceLiveUpgrade.acceptance.ts"),
        "--namespace", "$NamespacePrefix-voice-acceptance", "--image", $Image,
        "--evidence", (Join-Path $ReportDirectory "live-provider"),
        "--credential-file", (Resolve-Path -LiteralPath $LiveCredentialFile).Path,
        "--microphone-wav", (Resolve-Path -LiteralPath $MicrophoneFixture).Path
      )
      if ($MediaImage) { $liveArguments += @("--media-image", $MediaImage) }
      if ($LiveKitCloud) { $liveArguments += '--livekit-cloud' }
      Invoke-Checked "node" $liveArguments
    }
    if ($Stage -eq "VoicePrepare") {
      Initialize-VoiceAcceptance | Out-Host
    }
    if ($Stage -eq "VoiceVerify") {
      Test-VoiceDistributed
    }
    if ($Stage -eq "VoiceFaults") {
      Test-VoiceHostingRecovery
    }

    $version = Get-Kubectl @("version", "-o", "json") | ConvertFrom-Json
    $nodes = Get-Kubectl @("get", "nodes", "-o", "json") | ConvertFrom-Json
    $sourceStatus = ((& git -C $root status --porcelain=v1) -join "`n").Trim()
    $imageId = (& docker image inspect $Image --format "{{.Id}}").Trim()
    if ($LASTEXITCODE -ne 0 -or -not $imageId) {
      throw "Could not resolve the tested image identity"
    }
    $summary = [ordered]@{
      schemaVersion = 1
      status = "passed"
      stage = $Stage
      context = $Context
      namespacePrefix = $NamespacePrefix
      image = $Image
      imageId = $imageId
      logLevel = $LogLevel
      sourceCommit = (& git -C $root rev-parse HEAD).Trim()
      sourceDirty = [bool]$sourceStatus
      tools = [ordered]@{
        kubectl = $version.clientVersion.gitVersion
        kubernetes = $version.serverVersion.gitVersion
        helm = (& helm version --short).Trim()
        docker = (& docker version --format "{{.Client.Version}}").Trim()
      }
      nodes = @($nodes.items | ForEach-Object {
        [ordered]@{
          name = $_.metadata.name
          version = $_.status.nodeInfo.kubeletVersion
        }
      })
      evidenceFiles = @(Get-ChildItem -LiteralPath $ReportDirectory -File |
        Where-Object { $_.Name -ne "summary.json" } |
        Select-Object -ExpandProperty Name |
        Sort-Object)
      startedAt = $startedAt.ToUniversalTime().ToString("o")
      completedAt = (Get-Date).ToUniversalTime().ToString("o")
      durationSeconds = [math]::Round(((Get-Date) - $startedAt).TotalSeconds, 2)
    }
    $summary | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (
      Join-Path $ReportDirectory "summary.json"
    )
    Write-Output "GAIA Kubernetes acceptance completed successfully."
  } finally {
    foreach ($process in $portForwardProcesses) {
      if (-not $process.HasExited) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
      }
    }
    foreach ($path in $temporaryPaths) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }
}

function Assert-Tool([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "$Name is required for Kubernetes acceptance"
  }
}

function Resolve-Kubectl {
  if ($KubectlExecutable) {
    if (-not (Test-Path -LiteralPath $KubectlExecutable -PathType Leaf)) {
      throw "Configured kubectl executable does not exist"
    }
    return (Resolve-Path -LiteralPath $KubectlExecutable).Path
  }
  $wingetLink = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\kubectl.exe"
  if (Test-Path -LiteralPath $wingetLink -PathType Leaf) {
    return (Resolve-Path -LiteralPath $wingetLink).Path
  }
  $command = Get-Command kubectl -ErrorAction SilentlyContinue
  if (-not $command) {
    throw "kubectl is required for Kubernetes acceptance"
  }
  return $command.Source
}

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "$Command failed with exit code $LASTEXITCODE"
  }
}

function Get-Kubectl([string[]]$Arguments) {
  $output = & $kubectlCommand --context $Context @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "kubectl failed with exit code $LASTEXITCODE"
  }
  return ($output -join "`n").Trim()
}

function Assert-Cluster {
  $currentContext = (& $kubectlCommand config current-context).Trim()
  if ($currentContext -ne $Context) {
    throw "Refusing to run against '$currentContext'; expected '$Context'"
  }
  $nodes = Get-Kubectl @("get", "nodes", "-o", "json") | ConvertFrom-Json
  if ($nodes.items.Count -lt 2) {
    throw "Kubernetes acceptance requires at least two schedulable nodes"
  }
  $notReady = @($nodes.items | Where-Object {
    -not ($_.status.conditions | Where-Object { $_.type -eq "Ready" -and $_.status -eq "True" })
  })
  if ($notReady.Count -gt 0) {
    throw "Every Kubernetes node must be Ready"
  }
}

function Ensure-Namespace([string]$Namespace) {
  $existing = & $kubectlCommand --context $Context get namespace $Namespace `
    --ignore-not-found -o json
  if ($existing) {
    $namespaceObject = $existing | ConvertFrom-Json
    if ($namespaceObject.metadata.deletionTimestamp) {
      Wait-NamespaceAbsent $Namespace
    } else {
      $owner = $namespaceObject.metadata.labels."app.kubernetes.io/managed-by"
      if ($owner -ne "gaia-acceptance") {
        throw "Refusing to adopt namespace without gaia-acceptance ownership"
      }
    }
  }
  & $kubectlCommand --context $Context create namespace $Namespace --dry-run=client -o yaml |
    & $kubectlCommand --context $Context apply -f - | Out-Null
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "label", "namespace", $Namespace,
    "app.kubernetes.io/managed-by=gaia-acceptance", "--overwrite"
  )
}

function Reset-AcceptanceNamespace([string]$Namespace) {
  $existing = & $kubectlCommand --context $Context get namespace $Namespace `
    --ignore-not-found -o name
  if ($existing) {
    Remove-AcceptanceNamespace $Namespace
  }
  Ensure-Namespace $Namespace
}

function Wait-NamespaceAbsent([string]$Namespace, [int]$Seconds = 300) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $existing = & $kubectlCommand --context $Context get namespace $Namespace `
      --ignore-not-found -o name
    if (-not $existing) {
      return
    }
    Start-Sleep -Seconds 2
  }
  throw "Namespace $Namespace did not finish terminating"
}

function Remove-AcceptanceNamespace([string]$Namespace) {
  $label = & $kubectlCommand --context $Context get namespace $Namespace `
    --ignore-not-found `
    -o "jsonpath={.metadata.labels.app\.kubernetes\.io/managed-by}"
  if (-not $label) {
    return
  }
  if ($label -ne "gaia-acceptance") {
    throw "Refusing to delete namespace without gaia-acceptance ownership"
  }
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "delete", "namespace", $Namespace, "--wait=false"
  )
  Wait-NamespaceAbsent $Namespace
}

function New-SecretText([int]$Bytes = 48, [switch]$Hex) {
  $buffer = New-Object byte[] $Bytes
  $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $generator.GetBytes($buffer)
  } finally {
    $generator.Dispose()
  }
  if ($Hex) {
    return [BitConverter]::ToString($buffer).Replace("-", "")
  }
  return [Convert]::ToBase64String($buffer).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

function Write-Utf8NoBom([string]$Path, [string[]]$Lines) {
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllLines($Path, $Lines, $encoding)
}

function New-AcceptanceAuthEnvironment {
  $output = New-AcceptanceTemporaryFile
  $scriptFile = New-AcceptanceTemporaryFile
  $temporaryPaths.Add($output.FullName)
  $temporaryPaths.Add($scriptFile.FullName)
  $generator = @'
const crypto = require("node:crypto");
const fs = require("node:fs");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const kid = `gaia-acceptance-${crypto.randomBytes(8).toString("hex")}`;
fs.writeFileSync(process.argv[2], JSON.stringify({
  kid,
  privateKey: Buffer.from(privatePem, "utf8").toString("base64"),
  publicKeys: JSON.stringify({ [kid]: Buffer.from(publicPem, "utf8").toString("base64") }),
  refreshHmac: crypto.randomBytes(48).toString("base64url"),
  csrfHmac: crypto.randomBytes(48).toString("base64url"),
}), { mode: 0o600 });
'@
  Write-Utf8NoBom $scriptFile.FullName @($generator)
  & node $scriptFile.FullName $output.FullName
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to generate disposable authorization acceptance keys"
  }
  $generated = Get-Content -LiteralPath $output.FullName -Raw | ConvertFrom-Json
  if (
    -not $generated.kid -or
    -not $generated.privateKey -or
    -not $generated.publicKeys -or
    -not $generated.refreshHmac -or
    -not $generated.csrfHmac
  ) {
    throw "Disposable authorization acceptance keys were incomplete"
  }
  return @{
    Issuer = "https://gaia-acceptance.invalid"
    ActiveKid = $generated.kid
    PrivateKey = $generated.privateKey
    PublicKeys = $generated.publicKeys
    RefreshHmac = $generated.refreshHmac
    CsrfHmac = $generated.csrfHmac
  }
}

function Set-EnvironmentSecret([string]$Namespace, [bool]$Distributed) {
  $backendSecret = Get-Kubectl @(
    "-n", $Namespace, "get", "secret", "gaia-backend-env",
    "--ignore-not-found", "-o", "name"
  )
  $dependencySecret = if ($Distributed) {
    Get-Kubectl @(
      "-n", $Namespace, "get", "secret", "gaia-dependency-env",
      "--ignore-not-found", "-o", "name"
    )
  } else {
    ""
  }
  if ($backendSecret) {
    if ($Distributed -and -not $dependencySecret) {
      throw "Distributed acceptance dependency Secret is missing"
    }
    $existingSecret = Get-Kubectl @(
      "-n", $Namespace, "get", "secret", "gaia-backend-env", "-o", "json"
    ) | ConvertFrom-Json
    if (-not $existingSecret.data.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY) {
      Patch-Resource $Namespace "secret/gaia-backend-env" "merge" @{
        metadata = @{ resourceVersion = $existingSecret.metadata.resourceVersion }
        stringData = @{ TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY = New-SecretText -Bytes 32 -Hex }
      }
    }
    $script:ownerEmail = ConvertFrom-SecretValue (
      $existingSecret.data.INITIAL_OWNER_EMAIL
    )
    $script:ownerPassword = ConvertFrom-SecretValue (
      $existingSecret.data.INITIAL_OWNER_PASSWORD
    )
    return
  }
  if ($dependencySecret) {
    throw "Distributed acceptance backend Secret is missing"
  }

  $postgresPassword = New-SecretText
  $auth = New-AcceptanceAuthEnvironment
  $backendLines = @(
    "INITIAL_OWNER_EMAIL=$ownerEmail"
    "INITIAL_OWNER_PASSWORD=$ownerPassword"
    "JWT_ISSUER=$($auth.Issuer)"
    "AUTH_ACCESS_TOKEN_ACTIVE_KID=$($auth.ActiveKid)"
    "AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64=$($auth.PrivateKey)"
    "AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON=$($auth.PublicKeys)"
    "AUTH_REFRESH_TOKEN_HMAC_KEY=$($auth.RefreshHmac)"
    "TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY=$(New-SecretText -Bytes 32 -Hex)"
    "AUTH_CSRF_HMAC_KEY=$($auth.CsrfHmac)"
    "PASSWORD_RESET_TOKEN_HMAC_KEY=$(New-SecretText)"
    "EMAIL_CONFIRMATION_TOKEN_HMAC_KEY=$(New-SecretText)"
    "IDENTITY_LINK_TOKEN_HMAC_KEY=$(New-SecretText)"
    "POSTGRES_USER=gaia"
    "POSTGRES_PASSWORD=$postgresPassword"
    "POSTGRES_DATABASE_NAME=gaia"
    "BLOB_STORAGE_DELIVERY_SIGNING_KEY=$(New-SecretText)"
    "ALLOWED_ORIGINS=http://localhost"
    "FRONTEND_BASE_URL=http://localhost"
    "FRONTEND_ALLOWED_URLS=http://localhost"
    "ADMIN_FRONTEND_BASE_URL=http://localhost"
    "NOTIFICATIONS_PUSH_APNS_ENABLED=false"
    "NOTIFICATIONS_PUSH_WINDOWS_ENABLED=false"
    "OPENAI_API_KEY=gaia-acceptance-unused"
    "OPENAI_LLM_PROVIDER_ENABLED=false"
    "DEFAULT_MODEL=lmstudio/gaia-acceptance"
    "ANTHROPIC_API_KEY=gaia-acceptance-unused"
    "CEREBRAS_API_KEY=gaia-acceptance-unused"
    "COHERE_API_KEY=gaia-acceptance-unused"
    "DEEPSEEK_API_KEY=gaia-acceptance-unused"
    "GOOGLE_AI_API_KEY=gaia-acceptance-unused"
    "GROQ_API_KEY=gaia-acceptance-unused"
    "OPENROUTER_API_KEY=gaia-acceptance-unused"
    "AZURE_SPEECH_KEY=gaia-acceptance-unused"
    "AZURE_SPEECH_REGION=eastus"
    "DEEPGRAM_API_KEY=gaia-acceptance-unused"
    "ELEVENLABS_API_KEY=gaia-acceptance-unused"
    "AWS_ACCESS_KEY_ID=gaia-acceptance-unused"
    "AWS_SECRET_ACCESS_KEY=gaia-acceptance-unused"
    "AWS_DEFAULT_REGION=us-east-1"
    "MS_ENTRA_APP_REGISTRATION_TENANT_ID=00000000-0000-0000-0000-000000000001"
    "MS_ENTRA_ORGANIZATION_TENANT_MODE=single"
    "MS_ENTRA_ALLOWED_TENANT_IDS=[]"
    "MS_ENTRA_ENABLE_PERSONAL_ACCOUNTS=false"
    "MS_ENTRA_REQUIRED_DELEGATED_SCOPES=api.access"
    "MS_ENTRA_ID_APP_CLIENT_ID=00000000-0000-0000-0000-000000000002"
    "GAIA_AUTH_EMAIL_ENABLED=true"
    "LOG_LEVEL=$LogLevel"
  )
  $dependencyLines = @(
    "POSTGRES_USER=gaia"
    "POSTGRES_PASSWORD=$postgresPassword"
    "POSTGRES_DB=gaia"
  )
  Apply-SecretFromLines $Namespace "gaia-backend-env" $backendLines
  if ($Distributed) {
    Apply-SecretFromLines $Namespace "gaia-dependency-env" $dependencyLines
  }
}

function ConvertFrom-SecretValue([string]$Value) {
  return [System.Text.Encoding]::UTF8.GetString(
    [Convert]::FromBase64String($Value)
  )
}

function Apply-SecretFromLines(
  [string]$Namespace,
  [string]$Name,
  [string[]]$Lines
) {
  $envPath = New-AcceptanceTemporaryFile
  $yamlPath = New-AcceptanceTemporaryFile
  $temporaryPaths.Add($envPath.FullName)
  $temporaryPaths.Add($yamlPath.FullName)
  Write-Utf8NoBom $envPath.FullName $Lines
  $yaml = & $kubectlCommand --context $Context -n $Namespace create secret generic $Name `
    "--from-env-file=$($envPath.FullName)" --dry-run=client -o yaml
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to render secret $Name"
  }
  Write-Utf8NoBom $yamlPath.FullName $yaml
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "apply", "-f", $yamlPath.FullName
  )
}

function Apply-Fixture([string]$Namespace, [string]$Name) {
  if ($Name -eq "lmstudio-mock.yaml") {
    $sourcePath = Join-Path $fixtures "LmStudioFixture.ts"
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
      throw "Missing typed model fixture: $sourcePath"
    }
    $yamlPath = New-AcceptanceTemporaryFile
    $temporaryPaths.Add($yamlPath.FullName)
    $yaml = & $kubectlCommand --context $Context -n $Namespace create configmap gaia-acceptance-model `
      "--from-file=server.ts=$sourcePath" --dry-run=client -o json
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to render typed model fixture ConfigMap"
    }
    $manifest = ($yaml -join "`n") | ConvertFrom-Json
    $manifest.metadata | Add-Member -NotePropertyName labels -NotePropertyValue @{
      "app.kubernetes.io/name" = "gaia-acceptance-model"
      "app.kubernetes.io/part-of" = "gaia-acceptance"
    }
    Write-Utf8NoBom $yamlPath.FullName ($manifest | ConvertTo-Json -Depth 10)
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $Namespace, "apply", "-f", $yamlPath.FullName
    )
  }
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "apply", "-f", (Join-Path $fixtures $Name)
  )
}

function Patch-Resource(
  [string]$Namespace,
  [string]$Resource,
  [string]$PatchType,
  [hashtable]$Patch
) {
  $patchPath = New-AcceptanceTemporaryFile
  $temporaryPaths.Add($patchPath.FullName)
  $json = $Patch | ConvertTo-Json -Depth 12 -Compress
  Write-Utf8NoBom $patchPath.FullName @($json)
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "patch", $Resource,
    "--type=$PatchType", "--patch-file", $patchPath.FullName
  )
}

function Wait-Deployment([string]$Namespace, [string]$Name, [int]$Seconds = 300) {
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "rollout", "status",
    "deployment/$Name", "--timeout=$($Seconds)s"
  )
}

function Wait-ReadyPodCount(
  [string]$Namespace,
  [string]$Selector,
  [int]$Count,
  [int]$Seconds = 300
) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if ((Get-Pods $Namespace $Selector).Count -ge $Count) {
      return
    }
    Start-Sleep -Seconds 2
  }
  throw "Timed out waiting for $Count ready pods matching $Selector"
}

function Ensure-HelmDependencies {
  Invoke-Checked "helm" @(
    "repo", "add", "gaia-acceptance-bitnami",
    "https://charts.bitnami.com/bitnami", "--force-update"
  )
  Invoke-Checked "helm" @("dependency", "build", $chart)
}

function New-StandalonePvc([string]$Namespace) {
  $path = New-AcceptanceTemporaryFile
  $temporaryPaths.Add($path.FullName)
  @"
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: gaia-standalone-data
  labels:
    app.kubernetes.io/part-of: gaia-acceptance
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 2Gi
"@ | ForEach-Object { Write-Utf8NoBom $path.FullName @($_) }
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "apply", "-f", $path.FullName
  )
}

function Get-HelmImageArguments {
  if ($Image.Contains("@")) {
    $parts = $Image.Split("@", 2)
    return @(
      "--set-string", "image.repository=$($parts[0])",
      "--set-string", "image.digest=$($parts[1])",
      "--set-string", "image.tag="
    )
  }
  $lastColon = $Image.LastIndexOf(":")
  if ($lastColon -le $Image.LastIndexOf("/")) {
    throw "Image must include an explicit tag or digest"
  }
  return @(
    "--set-string", "image.repository=$($Image.Substring(0, $lastColon))",
    "--set-string", "image.tag=$($Image.Substring($lastColon + 1))"
  )
}

function Start-PortForward(
  [string]$Namespace,
  [string]$Target,
  [int]$RemotePort
) {
  $listener = [System.Net.Sockets.TcpListener]::new(
    [System.Net.IPAddress]::Loopback,
    0
  )
  $listener.Start()
  $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  $listener.Stop()
  $stdout = Join-Path $env:TEMP "gaia-port-forward-$([guid]::NewGuid()).out"
  $stderr = Join-Path $env:TEMP "gaia-port-forward-$([guid]::NewGuid()).err"
  $temporaryPaths.Add($stdout)
  $temporaryPaths.Add($stderr)
  $process = Start-Process $kubectlCommand -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @(
      "--context", $Context, "-n", $Namespace, "port-forward",
      $Target, "$port`:$RemotePort"
    )
  $portForwardProcesses.Add($process)
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    if ($process.HasExited) {
      throw "Port forward exited before becoming ready"
    }
    try {
      $client = [System.Net.Sockets.TcpClient]::new("127.0.0.1", $port)
      $client.Dispose()
      return "http://127.0.0.1:$port"
    } catch {
      Start-Sleep -Milliseconds 250
    }
  }
  throw "Port forward did not become ready"
}

function Invoke-ApiVerification(
  [string]$Namespace,
  [string]$PrimaryPod,
  [string]$SecondaryPod,
  [string]$ReportName
) {
  $primary = Start-PortForward $Namespace "pod/$PrimaryPod" 3001
  $secondary = if ($SecondaryPod) {
    Start-PortForward $Namespace "pod/$SecondaryPod" 3001
  } else {
    $primary
  }
  $env:GAIA_ACCEPTANCE_BASE_URL = $primary
  $env:GAIA_ACCEPTANCE_SECONDARY_BASE_URL = $secondary
  $env:GAIA_ACCEPTANCE_OWNER_EMAIL = $ownerEmail
  $env:GAIA_ACCEPTANCE_OWNER_PASSWORD = $ownerPassword
  $env:GAIA_ACCEPTANCE_MODEL = "lmstudio/gaia-acceptance"
  $env:GAIA_ACCEPTANCE_STREAM_BENCHMARK_DELTAS = "1000"
  try {
    $output = & node $verifier
    if ($LASTEXITCODE -ne 0) {
      throw "API verification failed"
    }
    Write-Utf8NoBom (
      Join-Path $ReportDirectory "$ReportName.json"
    ) @($output)
  } finally {
    Remove-Item Env:GAIA_ACCEPTANCE_BASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_SECONDARY_BASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_OWNER_EMAIL -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_OWNER_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_MODEL -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_STREAM_BENCHMARK_DELTAS -ErrorAction SilentlyContinue
  }
}

function Get-Pods([string]$Namespace, [string]$Selector) {
  $json = Get-Kubectl @(
    "-n", $Namespace, "get", "pods", "-l", $Selector,
    "--field-selector=status.phase=Running", "-o", "json"
  ) | ConvertFrom-Json
  $names = @(
    $json.items |
      Where-Object {
        -not $_.metadata.deletionTimestamp -and
        ($_.status.conditions | Where-Object {
          $_.type -eq "Ready" -and $_.status -eq "True"
        })
      } |
      ForEach-Object { $_.metadata.name } |
      Sort-Object
  )
  return ,$names
}

function Test-ImageAvailability {
  $namespace = "$NamespacePrefix-image-preflight"
  Ensure-Namespace $namespace
  try {
    $path = New-AcceptanceTemporaryFile
    $temporaryPaths.Add($path.FullName)
    @"
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: gaia-image-preflight
spec:
  selector:
    matchLabels:
      app: gaia-image-preflight
  template:
    metadata:
      labels:
        app: gaia-image-preflight
    spec:
      tolerations:
        - operator: Exists
      automountServiceAccountToken: false
      containers:
        - name: image
          image: $Image
          imagePullPolicy: $ImagePullPolicy
          command: ["node", "-e", "setInterval(() => {}, 60000)"]
"@ | ForEach-Object { Write-Utf8NoBom $path.FullName @($_) }
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "apply", "-f", $path.FullName
    )
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "rollout", "status",
      "daemonset/gaia-image-preflight", "--timeout=120s"
    )
  } finally {
    Remove-AcceptanceNamespace $namespace
  }
}

function Invoke-StandaloneRaw {
  $namespace = "$NamespacePrefix-standalone-raw-acceptance"
  Ensure-Namespace $namespace
  try {
    Set-EnvironmentSecret $namespace $false
    Apply-Fixture $namespace "lmstudio-mock.yaml"
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "apply", "-f",
      (Join-Path $root "infra\k8s\local\backend-deployment.local.yaml")
    )
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "set", "image",
      "deployment/gaia-backend", "backend=$Image"
    )
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "set", "env",
      "deployment/gaia-backend", "LOCAL_AGENT_TOOL_ENABLED=true"
    )
    Patch-Resource $namespace "deployment/gaia-backend" "strategic" @{
      spec = @{
        template = @{
          spec = @{
            containers = @(
              @{
                name = "backend"
                imagePullPolicy = $ImagePullPolicy
              }
            )
          }
        }
      }
    }
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "rollout", "restart",
      "deployment/gaia-backend"
    )
    Wait-Deployment $namespace "gaia-acceptance-model"
    Wait-Deployment $namespace "gaia-backend" 600
    $pod = (Get-Pods $namespace "app.kubernetes.io/name=gaia-backend")[0]
    Invoke-ApiVerification $namespace $pod "" "standalone-raw"
    Invoke-StandaloneRoutingVerification $namespace $pod "standalone-raw-routing"
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "delete", "pod", $pod, "--wait=true"
    )
    Wait-Deployment $namespace "gaia-backend" 300
  } finally {
    if ($CleanupStandalone) {
      Remove-AcceptanceNamespace $namespace
    }
  }
}

function Invoke-StandaloneHelm {
  $namespace = "$NamespacePrefix-standalone-helm-acceptance"
  Ensure-Namespace $namespace
  try {
    Set-EnvironmentSecret $namespace $false
    New-StandalonePvc $namespace
    Apply-Fixture $namespace "lmstudio-mock.yaml"
    Ensure-HelmDependencies
    $arguments = @(
      "upgrade", "--install", "gaia-standalone", $chart,
      "--namespace", $namespace,
      "--values", (Join-Path $PSScriptRoot "values-standalone.yaml"),
      "--wait", "--timeout", "10m"
    ) + (Get-HelmImageArguments)
    $arguments += @("--set-string", "image.pullPolicy=$ImagePullPolicy")
    Invoke-Checked "helm" $arguments
    $pods = Get-Pods $namespace "app.kubernetes.io/component=api"
    Invoke-ApiVerification $namespace $pods[0] "" "standalone-helm"
    Invoke-StandaloneRoutingVerification $namespace $pods[0] "standalone-helm-routing"
  } finally {
    if ($CleanupStandalone) {
      Remove-AcceptanceNamespace $namespace
    }
  }
}

function Invoke-StandaloneCombined {
  $namespace = "$NamespacePrefix-standalone-combined-acceptance"
  Reset-AcceptanceNamespace $namespace
  try {
    Set-EnvironmentSecret $namespace $true
    Apply-Fixture $namespace "distributed-dependencies.yaml"
    Apply-Fixture $namespace "lmstudio-mock.yaml"
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "rollout", "restart",
      "deployment/gaia-acceptance-model"
    )
    foreach ($deployment in @(
      "gaia-postgres", "gaia-redis", "gaia-azurite", "gaia-acceptance-model"
    )) {
      Wait-Deployment $namespace $deployment 300
    }
    Ensure-HelmDependencies
    $arguments = @(
      "upgrade", "--install", "gaia-standalone-combined", $chart,
      "--namespace", $namespace,
      "--values", (Join-Path $PSScriptRoot "values-standalone-combined.yaml"),
      "--wait", "--timeout", "10m"
    ) + (Get-HelmImageArguments)
    $arguments += @("--set-string", "image.pullPolicy=$ImagePullPolicy")
    Invoke-Checked "helm" $arguments
    Wait-Deployment $namespace "gaia-standalone-combined-gaia-backend" 600
    $pods = Get-Pods $namespace "app.kubernetes.io/component=api"
    Invoke-ApiVerification $namespace $pods[0] "" "standalone-combined"
    Invoke-StandaloneRoutingVerification `
      $namespace $pods[0] "standalone-combined-routing"
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "delete", "pod", $pods[0],
      "--wait=true"
    )
    Wait-Deployment $namespace "gaia-standalone-combined-gaia-backend" 600
    $replacement = (Get-Pods $namespace "app.kubernetes.io/component=api")[0]
    Invoke-ApiVerification `
      $namespace $replacement "" "standalone-combined-post-restart"
  } finally {
    if ($CleanupStandalone) {
      Remove-AcceptanceNamespace $namespace
    }
  }
}

function Invoke-DistributedHelm {
  $namespace = "$NamespacePrefix-distributed-acceptance"
  Reset-AcceptanceNamespace $namespace
  try {
    Set-EnvironmentSecret $namespace $true
    Apply-Fixture $namespace "distributed-dependencies.yaml"
    Apply-Fixture $namespace "lmstudio-mock.yaml"
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "rollout", "restart",
      "deployment/gaia-acceptance-model"
    )
    foreach ($deployment in @(
      "gaia-postgres", "gaia-redis", "gaia-azurite", "gaia-acceptance-model"
    )) {
      Wait-Deployment $namespace $deployment 600
    }
    Ensure-HelmDependencies
    $arguments = @(
      "upgrade", "--install", "gaia-distributed", $chart,
      "--namespace", $namespace,
      "--values", (Join-Path $PSScriptRoot "values-distributed.yaml"),
      "--wait", "--timeout", "15m"
    ) + (Get-HelmImageArguments)
    $arguments += @("--set-string", "image.pullPolicy=$ImagePullPolicy")
    Invoke-Checked "helm" $arguments
    Wait-Deployment $namespace "gaia-distributed-gaia-backend" 600
    Wait-Deployment $namespace "gaia-distributed-gaia-backend-worker" 600
    Wait-ReadyPodCount $namespace "app.kubernetes.io/component=api" 2 300
    Wait-ReadyPodCount $namespace "app.kubernetes.io/component=worker" 2 300

    $apiPods = Get-Pods $namespace "app.kubernetes.io/component=api"
    $workerPods = Get-Pods $namespace "app.kubernetes.io/component=worker"
    if ($apiPods.Count -lt 2 -or $workerPods.Count -lt 2) {
      throw "Distributed acceptance requires two API pods and two worker pods"
    }
    Ensure-DistributedPodPlacement $namespace
    Invoke-ApiVerification $namespace $apiPods[0] $apiPods[1] "distributed-helm"
    Invoke-DistributedFaults $false
    Test-Hpa $namespace
    Capture-ClusterEvidence $namespace
  } finally {
    if (-not $KeepDistributed) {
      Remove-AcceptanceNamespace $namespace
    }
  }
}

function Invoke-DistributedFaults([bool]$RefreshFixture = $true) {
  $namespace = "$NamespacePrefix-distributed-acceptance"
  if ($RefreshFixture) {
    Apply-Fixture $namespace "lmstudio-mock.yaml"
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $namespace, "rollout", "restart",
      "deployment/gaia-acceptance-model"
    )
    Wait-Deployment $namespace "gaia-acceptance-model" 300
  }
  $existingSecret = Get-Kubectl @(
    "-n", $namespace, "get", "secret", "gaia-backend-env", "-o", "json"
  ) | ConvertFrom-Json
  $script:ownerEmail = ConvertFrom-SecretValue (
    $existingSecret.data.INITIAL_OWNER_EMAIL
  )
  $script:ownerPassword = ConvertFrom-SecretValue (
    $existingSecret.data.INITIAL_OWNER_PASSWORD
  )
  $apiPods = Get-Pods $namespace "app.kubernetes.io/component=api"
  if ($apiPods.Count -lt 2) {
    throw "Distributed fault acceptance requires two ready API pods"
  }
  Ensure-DistributedPodPlacement $namespace
  Reset-AuthLoginRateLimit $namespace
  Invoke-DistributedMediaVerification $namespace $apiPods[0]
  Invoke-DistributedRoutingVerification $namespace $apiPods[0] $apiPods[1]
  Test-AggregateRateLimit $namespace $apiPods[0] $apiPods[1]
  Test-WorkerRecovery $namespace $apiPods[0]
  Test-RedisRecovery $namespace
  Test-RollingRestart $namespace
}

function Invoke-DistributedMediaVerification(
  [string]$Namespace,
  [string]$ApiPod
) {
  $env:GAIA_ACCEPTANCE_BASE_URL = Start-PortForward $Namespace "pod/$ApiPod" 3001
  $env:GAIA_ACCEPTANCE_STORAGE_BASE_URL = Start-PortForward $Namespace "service/gaia-azurite" 10000
  $env:GAIA_ACCEPTANCE_OWNER_EMAIL = $ownerEmail
  $env:GAIA_ACCEPTANCE_OWNER_PASSWORD = $ownerPassword
  $env:GAIA_ACCEPTANCE_MODEL = "lmstudio/gaia-acceptance"
  try {
    $output = & node $mediaVerifier
    if ($LASTEXITCODE -ne 0) {
      throw "Distributed media verification failed"
    }
    Write-Utf8NoBom (
      Join-Path $ReportDirectory "distributed-media.json"
    ) @($output)
    Assert-DistributedMediaPersistence $Namespace
  } finally {
    Remove-AcceptanceEnvironment
  }
}

function Assert-DistributedMediaPersistence([string]$Namespace) {
  $postgresPod = (Get-Pods $Namespace "app.kubernetes.io/name=gaia-postgres")[0]
  $query = @"
WITH durable_json AS (
  SELECT content::text AS value FROM messages
  UNION ALL SELECT payload::text FROM run_execution_snapshots
  UNION ALL SELECT payload::text FROM run_events
), audit AS (
  SELECT count(*) FILTER (
    WHERE value LIKE '%data:image%'
       OR value LIKE '%blob_image%'
       OR value LIKE '%blob_audio%'
       OR value LIKE '%blob_video%'
       OR value LIKE '%\"bucket\"%'
       OR value LIKE '%\"key\"%'
  ) AS unsafe_count
  FROM durable_json
)
SELECT unsafe_count || '|' || (SELECT count(*) FROM media_references) FROM audit;
"@
  $result = Get-Kubectl @(
    "-n", $Namespace, "exec", $postgresPod,
    "--", "psql", "-U", "gaia", "-d", "gaia", "-tAc", $query
  )
  if ($result -notmatch "^\s*0\|([1-9][0-9]*)\s*$") {
    throw "Distributed persistence retained unsafe media JSON or no media references"
  }
  [ordered]@{
    schemaVersion = 1
    status = "passed"
    unsafeCanonicalRows = 0
    mediaReferences = [int]$Matches[1]
  } | ConvertTo-Json | Set-Content -Encoding utf8 (
    Join-Path $ReportDirectory "distributed-media-persistence.json"
  )
}

function Ensure-DistributedPodPlacement([string]$Namespace) {
  foreach ($component in @("api", "worker")) {
    $nodes = Get-ComponentNodes $Namespace $component
    if ($nodes.Count -lt 2) {
      $pod = (Get-Pods $Namespace "app.kubernetes.io/component=$component")[0]
      Invoke-Checked $kubectlCommand @(
        "--context", $Context, "-n", $Namespace, "delete", "pod", $pod,
        "--wait=false"
      )
      Wait-ReadyPodCount $Namespace "app.kubernetes.io/component=$component" 2 300
      $nodes = Get-ComponentNodes $Namespace $component
    }
    if ($nodes.Count -lt 2) {
      throw "Distributed $component pods were not placed across both acceptance nodes"
    }
  }
}

function Get-ComponentNodes([string]$Namespace, [string]$Component) {
  $readyNames = Get-Pods $Namespace "app.kubernetes.io/component=$Component"
  return @(
    foreach ($pod in $readyNames) {
      Get-Kubectl @(
        "-n", $Namespace, "get", "pod", $pod,
        "-o", "jsonpath={.spec.nodeName}"
      )
    }
  ) | Sort-Object -Unique
}

function Invoke-DistributedRoutingVerification(
  [string]$Namespace,
  [string]$PrimaryPod,
  [string]$SecondaryPod
) {
  Invoke-RoutingVerification `
    $Namespace `
    $PrimaryPod `
    $SecondaryPod `
    "distributed" `
    "distributed-routing"
}

function Invoke-StandaloneRoutingVerification(
  [string]$Namespace,
  [string]$Pod,
  [string]$ReportName
) {
  Invoke-RoutingVerification `
    $Namespace `
    $Pod `
    $Pod `
    "standalone" `
    $ReportName
}

function Invoke-RoutingVerification(
  [string]$Namespace,
  [string]$PrimaryPod,
  [string]$SecondaryPod,
  [string]$RoutingMode,
  [string]$ReportName
) {
  $primary = Start-PortForward $Namespace "pod/$PrimaryPod" 3001
  $secondary = Start-PortForward $Namespace "pod/$SecondaryPod" 3001
  $env:GAIA_ACCEPTANCE_BASE_URL = $primary
  $env:GAIA_ACCEPTANCE_SECONDARY_BASE_URL = $secondary
  $env:GAIA_ACCEPTANCE_OWNER_EMAIL = $ownerEmail
  $env:GAIA_ACCEPTANCE_OWNER_PASSWORD = $ownerPassword
  $env:GAIA_ACCEPTANCE_MODEL = "lmstudio/gaia-acceptance"
  $env:GAIA_ACCEPTANCE_ROUTING_MODE = $RoutingMode
  try {
    $output = & node $routingVerifier
    if ($LASTEXITCODE -ne 0) {
      throw "$RoutingMode routed local-agent verification failed"
    }
    Write-Utf8NoBom (
      Join-Path $ReportDirectory "$ReportName.json"
    ) @($output)
  } finally {
    Remove-AcceptanceEnvironment
  }
}

function Test-AggregateRateLimit(
  [string]$Namespace,
  [string]$PrimaryPod,
  [string]$SecondaryPod
) {
  Reset-AuthLoginRateLimit $Namespace
  $env:GAIA_ACCEPTANCE_BASE_URL = Start-PortForward $Namespace "pod/$PrimaryPod" 3001
  $env:GAIA_ACCEPTANCE_SECONDARY_BASE_URL = Start-PortForward $Namespace "pod/$SecondaryPod" 3001
  try {
    $output = & node $rateLimitVerifier
    if ($LASTEXITCODE -ne 0) {
      throw "Distributed aggregate rate-limit verification failed"
    }
    Write-Utf8NoBom (
      Join-Path $ReportDirectory "distributed-rate-limit.json"
    ) @($output)
  } finally {
    Reset-AuthLoginRateLimit $Namespace
    Remove-Item Env:GAIA_ACCEPTANCE_BASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_SECONDARY_BASE_URL -ErrorAction SilentlyContinue
  }
}

function Reset-AuthLoginRateLimit([string]$Namespace) {
  $redisPod = (Get-Pods $Namespace "app.kubernetes.io/name=gaia-redis")[0]
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "exec", $redisPod,
    "--", "sh", "-c",
    "redis-cli --scan --pattern 'gaia:rate-limit:auth-login:*' | xargs -r redis-cli del >/dev/null"
  )
}

function Test-WorkerRecovery([string]$Namespace, [string]$ApiPod) {
  $readyFile = Join-Path $env:TEMP "gaia-worker-recovery-$([guid]::NewGuid()).ready"
  $stdout = Join-Path $ReportDirectory "distributed-worker-recovery.json"
  $stderr = Join-Path $ReportDirectory "distributed-worker-recovery.err"
  $temporaryPaths.Add($readyFile)
  $env:GAIA_ACCEPTANCE_BASE_URL = Start-PortForward $Namespace "pod/$ApiPod" 3001
  $env:GAIA_ACCEPTANCE_OWNER_EMAIL = $ownerEmail
  $env:GAIA_ACCEPTANCE_OWNER_PASSWORD = $ownerPassword
  $env:GAIA_ACCEPTANCE_MODEL = "lmstudio/gaia-acceptance"
  $env:GAIA_ACCEPTANCE_READY_FILE = $readyFile
  $process = Start-Process node -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @($workerRecoveryVerifier)
  try {
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath $readyFile)) {
      if ($process.HasExited) {
        throw "Worker recovery verifier exited before creating its run"
      }
      Start-Sleep -Milliseconds 250
    }
    if (-not (Test-Path -LiteralPath $readyFile)) {
      throw "Worker recovery run was not created"
    }
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $Namespace, "delete", "pods",
      "-l", "app.kubernetes.io/component=worker", "--wait=false"
    )
    Wait-Deployment $Namespace "gaia-distributed-gaia-backend-worker" 300
    $process.WaitForExit()
    $process.Refresh()
    if (-not $process.HasExited -or ($null -ne $process.ExitCode -and $process.ExitCode -ne 0)) {
      throw "Worker recovery verification failed"
    }
  } finally {
    Remove-AcceptanceEnvironment
    Remove-Item Env:GAIA_ACCEPTANCE_READY_FILE -ErrorAction SilentlyContinue
    if (-not $process.HasExited) {
      Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

function Test-RedisRecovery([string]$Namespace) {
  Invoke-Checked $kubectlCommand @(
    "--context", $Context, "-n", $Namespace, "scale",
    "deployment/gaia-redis", "--replicas=0"
  )
  try {
    Wait-ReadyReplicaCount $Namespace "gaia-distributed-gaia-backend" 0 120
    Wait-ReadyReplicaCount $Namespace "gaia-distributed-gaia-backend-worker" 0 120
  } finally {
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $Namespace, "scale",
      "deployment/gaia-redis", "--replicas=1"
    )
    Wait-Deployment $Namespace "gaia-redis" 300
    Wait-ReadyPodCount $Namespace "app.kubernetes.io/component=api" 2 300
    Wait-ReadyPodCount $Namespace "app.kubernetes.io/component=worker" 2 300
  }
  [ordered]@{
    schemaVersion = 1
    status = "passed"
    dependency = "redis"
    readinessFailedClosed = $true
    recovered = $true
  } | ConvertTo-Json | Set-Content -Encoding utf8 (
    Join-Path $ReportDirectory "distributed-redis-recovery.json"
  )
}

function Wait-ReadyReplicaCount(
  [string]$Namespace,
  [string]$Deployment,
  [int]$Expected,
  [int]$Seconds
) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $value = Get-Kubectl @(
      "-n", $Namespace, "get", "deployment", $Deployment,
      "-o", "jsonpath={.status.readyReplicas}"
    )
    $count = if ($value) { [int]$value } else { 0 }
    if ($count -eq $Expected) {
      return
    }
    Start-Sleep -Seconds 2
  }
  throw "Deployment $Deployment did not reach $Expected ready replicas"
}

function Test-RollingRestart([string]$Namespace) {
  foreach ($deployment in @(
    "gaia-distributed-gaia-backend",
    "gaia-distributed-gaia-backend-worker"
  )) {
    Invoke-Checked $kubectlCommand @(
      "--context", $Context, "-n", $Namespace, "rollout", "restart",
      "deployment/$deployment"
    )
    Wait-Deployment $Namespace $deployment 600
  }
  $apiPods = Get-Pods $Namespace "app.kubernetes.io/component=api"
  Invoke-ApiVerification $Namespace $apiPods[0] $apiPods[1] "distributed-post-restart"
}

function Remove-AcceptanceEnvironment {
  Remove-Item Env:GAIA_ACCEPTANCE_BASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:GAIA_ACCEPTANCE_SECONDARY_BASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:GAIA_ACCEPTANCE_OWNER_EMAIL -ErrorAction SilentlyContinue
  Remove-Item Env:GAIA_ACCEPTANCE_OWNER_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:GAIA_ACCEPTANCE_MODEL -ErrorAction SilentlyContinue
  Remove-Item Env:GAIA_ACCEPTANCE_ROUTING_MODE -ErrorAction SilentlyContinue
  Remove-Item Env:GAIA_ACCEPTANCE_STORAGE_BASE_URL -ErrorAction SilentlyContinue
}

function Test-Hpa([string]$Namespace) {
  $serviceUrl = Start-PortForward $Namespace "service/gaia-distributed-gaia-backend" 3001
  $env:GAIA_ACCEPTANCE_BASE_URL = $serviceUrl
  $env:GAIA_ACCEPTANCE_LOAD_DURATION_MS = "90000"
  $loadReport = Join-Path $ReportDirectory "hpa-load.json"
  $loadError = Join-Path $ReportDirectory "hpa-load.err"
  $process = Start-Process node -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $loadReport -RedirectStandardError $loadError `
    -ArgumentList @($loadGenerator)
  try {
    $loadStartedAt = Get-Date
    $deadline = (Get-Date).AddMinutes(5)
    $scaled = $false
    $scaleUpAt = $null
    $peakReplicas = 2
    while ((Get-Date) -lt $deadline -and -not $process.HasExited) {
      $replicas = [int](Get-Kubectl @(
        "-n", $Namespace, "get", "deployment",
        "gaia-distributed-gaia-backend",
        "-o", "jsonpath={.status.replicas}"
      ))
      $peakReplicas = [math]::Max($peakReplicas, $replicas)
      if ($replicas -ge 3) {
        $scaled = $true
        $scaleUpAt = Get-Date
        break
      }
      Start-Sleep -Seconds 10
    }
    $process.WaitForExit()
    $process.WaitForExit()
    $process.Refresh()
    if (
      -not $process.HasExited -or
      ($null -ne $process.ExitCode -and $process.ExitCode -ne 0)
    ) {
      throw "HPA load generation failed with exit code $($process.ExitCode)"
    }
    if (-not $scaled) {
      throw "API HPA did not scale to at least three replicas"
    }
    $loadResult = Get-Content -LiteralPath $loadReport -Raw | ConvertFrom-Json
    if ($loadResult.failures -gt [math]::Max(10, [math]::Floor($loadResult.requests * 0.02))) {
      throw "HPA load exceeded the accepted failure threshold"
    }

    $scaleDownDeadline = (Get-Date).AddMinutes(10)
    $scaledDown = $false
    while ((Get-Date) -lt $scaleDownDeadline) {
      $replicas = [int](Get-Kubectl @(
        "-n", $Namespace, "get", "deployment",
        "gaia-distributed-gaia-backend",
        "-o", "jsonpath={.status.replicas}"
      ))
      if ($replicas -le 2) {
        $scaledDown = $true
        break
      }
      Start-Sleep -Seconds 15
    }
    if (-not $scaledDown) {
      throw "API HPA did not return to two replicas"
    }

    [ordered]@{
      schemaVersion = 1
      scaleUpSeconds = [math]::Round(($scaleUpAt - $loadStartedAt).TotalSeconds, 2)
      peakReplicas = $peakReplicas
      finalReplicas = $replicas
      requests = $loadResult.requests
      failures = $loadResult.failures
    } | ConvertTo-Json | Set-Content -Encoding utf8 (
      Join-Path $ReportDirectory "hpa-transition.json"
    )
  } finally {
    Remove-Item Env:GAIA_ACCEPTANCE_BASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:GAIA_ACCEPTANCE_LOAD_DURATION_MS -ErrorAction SilentlyContinue
    if (-not $process.HasExited) {
      Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

function Capture-ClusterEvidence([string]$Namespace) {
  $evidence = [ordered]@{
    capturedAt = (Get-Date).ToUniversalTime().ToString("o")
    nodes = (Get-Kubectl @("get", "nodes", "-o", "json") | ConvertFrom-Json).items |
      ForEach-Object {
        [ordered]@{ name = $_.metadata.name; version = $_.status.nodeInfo.kubeletVersion }
      }
    pods = (Get-Kubectl @("-n", $Namespace, "get", "pods", "-o", "json") |
      ConvertFrom-Json).items | ForEach-Object {
        [ordered]@{
          name = $_.metadata.name
          node = $_.spec.nodeName
          phase = $_.status.phase
          ready = [bool]($_.status.conditions | Where-Object {
            $_.type -eq "Ready" -and $_.status -eq "True"
          })
        }
      }
  }
  $evidence | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (
    Join-Path $ReportDirectory "distributed-cluster.json"
  )
}

. (Join-Path $PSScriptRoot "VoiceHosting.Acceptance.ps1")

Invoke-Main
