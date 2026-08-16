#Requires -Version 5.1
<#
.SYNOPSIS
  Copy the product version from VERSION into stamped locations, then regenerate DOCs HTML.

.DESCRIPTION
  VERSION is the source of truth (Version, Released, cache-bust). This script updates:

    app/config.js          version / cache-bust string
    README.md              header Version / Last updated
    SETUP-FIRST.txt        Version line

  Then runs tools/render-docs.ps1.

  Does NOT rewrite historical changelog headings or anything under dist/.

  Usage (from repo root or tools\):
    powershell -File tools\sync-version.ps1
    powershell -File tools\sync-version.ps1 -WhatIf
    powershell -File tools\sync-version.ps1 -SkipRender
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$SkipRender
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Root

$utf8 = New-Object System.Text.UTF8Encoding $false
$VerFile = Join-Path $Root "VERSION"
if (-not (Test-Path -LiteralPath $VerFile)) { throw "Missing VERSION at $VerFile" }

function Read-Utf8([string]$Path) {
    return [System.IO.File]::ReadAllText($Path, $utf8)
}

function Write-Utf8([string]$Path, [string]$Text) {
    [System.IO.File]::WriteAllText($Path, $Text, $utf8)
}

function RelPath([string]$Path) {
    return $Path.Substring($Root.Length).TrimStart('\', '/')
}

$verText = Read-Utf8 $VerFile
$vm = [regex]::Match($verText, '(?m)^Version:\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$')
if (-not $vm.Success) { throw "VERSION is missing a 'Version: x.y.z' line." }
$Version = $vm.Groups[1].Value

$rm = [regex]::Match($verText, '(?m)^Released:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})\s*$')
$Released = if ($rm.Success) { $rm.Groups[1].Value } else { Get-Date -Format "yyyy-MM-dd" }

$bm = [regex]::Match($verText, '(?m)^Runtime cache-bust string \(app/config\.js\):\s*(\S+)\s*$')
if (-not $bm.Success) {
    $bm = [regex]::Match($verText, '(?m)^Runtime cache-bust string \([^)]+\):\s*(\S+)\s*$')
}
$CacheBust = if ($bm.Success) { $bm.Groups[1].Value } else { $Version }

if ($CacheBust -notmatch '^[0-9]+\.[0-9]+\.[0-9]+') {
    throw "Cache-bust '$CacheBust' must start with a semver (e.g. $Version-my-slug)."
}
if (-not $CacheBust.StartsWith($Version)) {
    $suffix = ""
    if ($CacheBust -match '^[0-9]+\.[0-9]+\.[0-9]+(-.+)$') { $suffix = $Matches[1] }
    $fixed = $Version + $suffix
    Write-Warning "Cache-bust '$CacheBust' does not start with $Version. Using '$fixed'."
    $CacheBust = $fixed
    $verText = [regex]::Replace(
        $verText,
        '(?m)^(Runtime cache-bust string \([^)]+\):\s*)\S+\s*$',
        ('${1}' + $CacheBust)
    )
}

$changed = New-Object System.Collections.Generic.List[string]
$unchanged = New-Object System.Collections.Generic.List[string]

function Save-IfChanged([string]$Path, [string]$NewText) {
    if (-not (Test-Path -LiteralPath $Path)) {
        Write-Warning "Skip (missing): $(RelPath $Path)"
        return
    }
    $old = Read-Utf8 $Path
    $rel = RelPath $Path
    if ($old -eq $NewText) {
        [void]$unchanged.Add($rel)
        return
    }
    [void]$changed.Add($rel)
    if ($PSCmdlet.ShouldProcess($rel, "stamp $Version")) {
        Write-Utf8 $Path $NewText
    }
}

Write-Host ""
Write-Host "GA PDF Editor - stamp version from VERSION" -ForegroundColor Cyan
Write-Host "  Version    : $Version"
Write-Host "  Released   : $Released"
Write-Host "  Cache-bust : $CacheBust"
Write-Host ""

Save-IfChanged $VerFile $verText

$cfgPath = Join-Path $Root "app\config.js"
if (Test-Path -LiteralPath $cfgPath) {
    $cfg = Read-Utf8 $cfgPath
    $cfg2 = [regex]::Replace($cfg, '(version:\s*")[^"]+(")', ('${1}' + $CacheBust + '${2}'), 1)
    Save-IfChanged $cfgPath $cfg2
}

$readme = Join-Path $Root "README.md"
if (Test-Path -LiteralPath $readme) {
    $t = Read-Utf8 $readme
    $t = [regex]::Replace($t, '\| \*\*Version\*\* \| \*\*\d+\.\d+\.\d+\*\* \|', "| **Version** | **$Version** |")
    $t = [regex]::Replace($t, '\| \*\*Last updated\*\* \| \d{4}-\d{2}-\d{2} \|', "| **Last updated** | $Released |")
    $t = [regex]::Replace($t, '\(semver \*\*\d+\.\d+\.\d+\*\*\)', "(semver **$Version**)")
    $t = [regex]::Replace($t, 'GA PDF Editor \d+\.\d+\.\d+', "GA PDF Editor $Version")
    Save-IfChanged $readme $t
}

$setup = Join-Path $Root "SETUP-FIRST.txt"
if (Test-Path -LiteralPath $setup) {
    $t = Read-Utf8 $setup
    $t = [regex]::Replace($t, '(?m)^Version:\s*\d+\.\d+\.\d+', "Version: $Version")
    Save-IfChanged $setup $t
}

Write-Host ""
if ($changed.Count) {
    Write-Host ("Updated {0} file(s):" -f $changed.Count) -ForegroundColor Green
    $changed | ForEach-Object { Write-Host "  $_" }
} else {
    Write-Host "No source files needed a stamp (already at $Version)."
}
if ($unchanged.Count) {
    Write-Host ("Already current ({0}): {1}" -f $unchanged.Count, ($unchanged -join ", ")) -ForegroundColor DarkGray
}

if (-not $SkipRender) {
    $render = Join-Path $Root "tools\render-docs.ps1"
    if (-not (Test-Path -LiteralPath $render)) { throw "Missing $render" }
    Write-Host ""
    Write-Host "Regenerating DOCs HTML..." -ForegroundColor Cyan
    if ($PSCmdlet.ShouldProcess("tools/render-docs.ps1", "run")) {
        & powershell -NoProfile -File $render
        if ($LASTEXITCODE -ne 0) { throw "render-docs.ps1 failed ($LASTEXITCODE)" }
    }
}

Write-Host ""
Write-Host "Done. Product $Version  /  cache-bust $CacheBust" -ForegroundColor Cyan
