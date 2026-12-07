<#
.SYNOPSIS
    Registers the OneFP&A desktop Excel add-in for the CURRENT USER only.

.DESCRIPTION
    Zero administration: writes to HKCU and %LOCALAPPDATA% only. No HKLM, no elevation, no UAC.
    The manifest is fetched from the running local sidecar, so it can only ever reference
    http://127.0.0.1:<port>.

.PARAMETER LoopbackOrigin
    The sidecar origin, e.g. http://127.0.0.1:43123 (printed by OneFPA.Host).

.PARAMETER CompanyId
    Company UUID the workbook bridge is scoped to.

.PARAMETER DesktopToken
    Loopback desktop token (read from the DPAPI vault by OneFPA.Host, never stored here).

.PARAMETER Uninstall
    Removes the per-user catalog registration and the local manifest folder.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)][string]$LoopbackOrigin,
    [Parameter(Mandatory = $false)][string]$CompanyId,
    [Parameter(Mandatory = $false)][string]$DesktopToken,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$catalogId = '{2E1C6D1B-9B77-4E2A-9F3D-0F6A6A4C1E71}'
$addinDir = Join-Path $env:LOCALAPPDATA 'OneFPA\ExcelAddin'
$catalogDir = Join-Path $addinDir 'catalog'
$wefKey = "HKCU:\Software\Microsoft\Office\16.0\WEF\TrustedCatalogs\$catalogId"

if ($Uninstall) {
    if (Test-Path $wefKey) { Remove-Item -Path $wefKey -Recurse -Force }
    if (Test-Path $addinDir) { Remove-Item -Path $addinDir -Recurse -Force }
    Write-Output 'STATUS=UNINSTALLED scope=HKCU'
    exit 0
}

if (-not $LoopbackOrigin -or -not $CompanyId -or -not $DesktopToken) {
    throw 'LOOPBACK_ORIGIN_REQUIRED: pass -LoopbackOrigin http://127.0.0.1:<port> -CompanyId <uuid> -DesktopToken <token>.'
}

# Loopback-only by construction: refuse anything else before a single byte is written.
if ($LoopbackOrigin -notmatch '^http://127\.0\.0\.1:\d{2,5}$') {
    throw 'SIDELOAD_ORIGIN_INVALID: the desktop add-in may only point at http://127.0.0.1:<port>.'
}

$parsedCompanyId = [guid]::Empty
if (-not [guid]::TryParse($CompanyId, [ref]$parsedCompanyId)) {
    throw "COMPANY_ID_INVALID: -CompanyId must be a valid UUID, got '$CompanyId'."
}

$headers = @{ 'X-OneFPA-Desktop-Token' = $DesktopToken }
$uri = "$LoopbackOrigin/api/companies/$CompanyId/spreadsheets/excel/desktop-manifest?origin=$([uri]::EscapeDataString($LoopbackOrigin))"
$response = Invoke-RestMethod -Uri $uri -Headers $headers -Method Get

New-Item -ItemType Directory -Path $catalogDir -Force | Out-Null
$manifestPath = Join-Path $catalogDir 'onefpa-desktop.xml'
Set-Content -Path $manifestPath -Value $response.manifestXml -Encoding UTF8 -NoNewline

New-Item -Path $wefKey -Force | Out-Null
New-ItemProperty -Path $wefKey -Name 'Id' -Value $catalogId -PropertyType String -Force | Out-Null
New-ItemProperty -Path $wefKey -Name 'Url' -Value $catalogDir -PropertyType String -Force | Out-Null
New-ItemProperty -Path $wefKey -Name 'Flags' -Value 1 -PropertyType DWord -Force | Out-Null

Write-Output "STATUS=REGISTERED scope=HKCU catalog=$catalogDir manifest=$manifestPath admin_required=false"
