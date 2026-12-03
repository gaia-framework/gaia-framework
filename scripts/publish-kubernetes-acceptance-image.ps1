[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$SourceImage,
  [Parameter(Mandatory = $true)]
  [string]$Tag,
  [string]$RegistryContainer = "gaia-acceptance-registry",
  [int]$RegistryPort = 5000
)

$ErrorActionPreference = "Stop"
if ($Tag -notmatch "^[0-9a-fA-F]{40}$") {
  throw "Tag must be the full 40-character source commit SHA"
}

docker image inspect $SourceImage | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "Source image $SourceImage does not exist"
}

$containerId = docker ps -a --filter "name=^/$RegistryContainer$" --format "{{.ID}}"
if (-not $containerId) {
  docker run -d --restart unless-stopped -p "$RegistryPort`:5000" `
    --name $RegistryContainer registry:2 | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Could not create the local acceptance registry"
  }
} else {
  docker start $RegistryContainer | Out-Null
}

$target = "localhost:$RegistryPort/gaiaframework-backend:$Tag"
docker tag $SourceImage $target
docker push $target | Out-Host
if ($LASTEXITCODE -ne 0) {
  throw "Could not publish $target to the local acceptance registry"
}

Write-Output $target
