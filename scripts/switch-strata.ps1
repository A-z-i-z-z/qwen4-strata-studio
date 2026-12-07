param(
  [Parameter(Mandatory=$true)]
  [string]$ProfileId,
  [int]$Port = 8095
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$cfgPath = Join-Path $root "configs\strata-$ProfileId.json"

if (-not (Test-Path $cfgPath)) {
  Write-Host "[switch] Config not materialized yet; running generate-configs.ps1..."
  & (Join-Path $PSScriptRoot "generate-configs.ps1") -Root $root
}

if (-not (Test-Path $cfgPath)) {
  Write-Error "Config not found: $cfgPath"
  exit 1
}

$logsDir = Join-Path $root "logs"
if (-not (Test-Path $logsDir)) {
  New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
}

Write-Host "[switch] Stopping any existing Strata server on port $Port..."
$pidFile = Join-Path $logsDir "strata-server.pid"
if (Test-Path $pidFile) {
  $oldPid = (Get-Content $pidFile -Raw).Trim()
  if ($oldPid -match '^\d+$') {
    & taskkill /T /F /PID $oldPid 2>$null | Out-Null
  }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
Get-Process strata, strata-vision -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

$src = Join-Path $root "strata-src\terminal"
if (-not (Test-Path $src)) {
  Write-Error "strata-src\terminal not found. Follow the README Setup steps to clone and build Strata first."
  exit 1
}

$stdoutLog = Join-Path $logsDir "serve-stdout.log"
$stderrLog = Join-Path $logsDir "serve-stderr.log"
$env:PYTHONPATH = $src

Write-Host "[switch] Launching Strata profile: $ProfileId on http://127.0.0.1:$Port"
$p = Start-Process -FilePath "python" `
  -ArgumentList @("-m", "serve.server", "--engine", "strata", "--config", "`"$cfgPath`"", "--port", "$Port") `
  -WorkingDirectory $src `
  -WindowStyle Hidden `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -PassThru

Set-Content -Path $pidFile -Value $p.Id -Encoding ASCII
$activeJson = (@{ profileId = $ProfileId; pid = $p.Id; port = $Port; startedAt = (Get-Date).ToString("o") } | ConvertTo-Json)
[System.IO.File]::WriteAllText((Join-Path $root "configs\active-profile.json"), $activeJson, [System.Text.UTF8Encoding]::new($false))

$deadline = (Get-Date).AddSeconds(210)
while ((Get-Date) -lt $deadline) {
  if ($p.HasExited) {
    Write-Error "Strata server exited early with code $($p.ExitCode). Check $stderrLog"
    exit 1
  }
  try {
    $h = Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 2
    if ($h.status -ne "loading" -and $h.status -ne "starting") {
      Write-Host "[switch] READY: $($h.model) (max_context=$($h.max_context), images=$($h.images))"
      exit 0
    }
  } catch {}
  Start-Sleep -Seconds 1
}

Write-Error "Timed out waiting for Strata server readiness."
exit 1
