<#
.SYNOPSIS
  Materializes portable Strata config templates into runnable local JSON configs.
.DESCRIPTION
  Replaces {{STUDIO_ROOT}} in configs/templates/strata-*.template.json with the
  current repository root path (escaped for JSON) and writes UTF-8 (no BOM) files
  into configs/strata-*.json.
#>
param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$ErrorActionPreference = "Stop"
$tplDir = Join-Path $Root "configs\templates"
$outDir = Join-Path $Root "configs"
$logsDir = Join-Path $Root "logs"

if (-not (Test-Path $logsDir)) {
  New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
}

$escapedRoot = $Root.TrimEnd('\').Replace('\', '\\')
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

$templates = Get-ChildItem -LiteralPath $tplDir -Filter "strata-*.template.json" -File
if ($templates.Count -eq 0) {
  Write-Error "No template files found in $tplDir"
  exit 1
}

foreach ($tpl in $templates) {
  $outName = $tpl.Name -replace '\.template\.json$', '.json'
  $outPath = Join-Path $outDir $outName
  $raw = [System.IO.File]::ReadAllText($tpl.FullName, $utf8NoBom)
  $rendered = $raw.Replace("{{STUDIO_ROOT}}", $escapedRoot)
  [System.IO.File]::WriteAllText($outPath, $rendered, $utf8NoBom)
  Write-Host "[configs] Generated $outName"
}
