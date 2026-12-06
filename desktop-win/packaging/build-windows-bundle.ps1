<#
.SYNOPSIS
    Reproducible Windows bundle builder for OneFP&A Desktop (WI-0098B).

.DESCRIPTION
    Produces two staging layouts:

      staging\portable\   copy-and-run folder (OneFPA.Host.exe + node\ + server\ + dist\)
      staging\msix\       MSIX payload (same tree + AppxManifest.xml) ready for MakeAppx + signtool

    The output is UNSIGNED on purpose. Signing needs the Authenticode EV certificate that only
    WI-0098-OWN can supply; this script prints the exact command and refuses to fake it.

.PARAMETER Version
    Four-part package version, e.g. 1.0.0.0.
#>
[CmdletBinding()]
param(
    [string]$Version = '1.0.0.0',
    [string]$NodeVersion = '22.11.0',
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$staging = Join-Path $PSScriptRoot 'staging'
$portable = Join-Path $staging 'portable'
$msix = Join-Path $staging 'msix'

function Assert-LastExit([string]$what) {
    if ($LASTEXITCODE -ne 0) { throw "STEP_FAILED: $what exited with $LASTEXITCODE." }
}

Write-Output "== 1/6 node dependencies"
Push-Location $root
npm ci
Assert-LastExit 'npm ci'

Write-Output "== 2/6 web bundle"
npm run build
Assert-LastExit 'npm run build'

Write-Output "== 3/6 server bundle (tsc -> dist-server)"
npx tsc -p tsconfig.server.json --outDir dist-server
Assert-LastExit 'tsc server'

Write-Output "== 4/6 .NET host + compute"
dotnet publish (Join-Path $root 'desktop-win\OneFPA.Host\OneFPA.Host.csproj') -c Release -r win-x64 --self-contained false -o (Join-Path $staging 'bin-host')
Assert-LastExit 'dotnet publish OneFPA.Host'
dotnet publish (Join-Path $root 'desktop-win\OneFPA.Compute\OneFPA.Compute.csproj') -c Release -r win-x64 --self-contained false -o (Join-Path $staging 'bin-compute')
Assert-LastExit 'dotnet publish OneFPA.Compute'

if (-not $SkipTests) {
    Write-Output "== 4b/6 dotnet tests (host + compute parity)"
    dotnet test (Join-Path $root 'desktop-win\OneFPA.Desktop.sln') -c Release --no-build
    Assert-LastExit 'dotnet test'
}

Write-Output "== 5/6 assemble portable layout"
if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
New-Item -ItemType Directory -Path $portable -Force | Out-Null
Copy-Item (Join-Path $staging 'bin-host\*') $portable -Recurse
New-Item -ItemType Directory -Path (Join-Path $portable 'compute') -Force | Out-Null
Copy-Item (Join-Path $staging 'bin-compute\*') (Join-Path $portable 'compute') -Recurse
New-Item -ItemType Directory -Path (Join-Path $portable 'dist') -Force | Out-Null
Copy-Item (Join-Path $root 'dist\*') (Join-Path $portable 'dist') -Recurse
New-Item -ItemType Directory -Path (Join-Path $portable 'server') -Force | Out-Null
Copy-Item (Join-Path $root 'dist-server\*') (Join-Path $portable 'server') -Recurse

Write-Output "== 6/6 bundle Node runtime ($NodeVersion)"
$nodeZip = Join-Path $staging "node-v$NodeVersion-win-x64.zip"
Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-win-x64.zip" -OutFile $nodeZip
Expand-Archive -Path $nodeZip -DestinationPath (Join-Path $staging 'node-raw') -Force
New-Item -ItemType Directory -Path (Join-Path $portable 'node') -Force | Out-Null
Copy-Item (Join-Path $staging "node-raw\node-v$NodeVersion-win-x64\node.exe") (Join-Path $portable 'node\node.exe')

# MSIX payload mirrors the portable tree and adds the manifest + assets.
New-Item -ItemType Directory -Path $msix -Force | Out-Null
Copy-Item (Join-Path $portable '*') $msix -Recurse
Copy-Item (Join-Path $PSScriptRoot 'Package.appxmanifest') (Join-Path $msix 'AppxManifest.xml') -Force
(Get-Content (Join-Path $msix 'AppxManifest.xml')) -replace 'Version="1\.0\.0\.0"', "Version=`"$Version`"" |
    Set-Content (Join-Path $msix 'AppxManifest.xml')

Write-Output "STATUS=BUILT_UNSIGNED portable=$portable msix=$msix version=$Version"
Write-Output "NEXT (WI-0098-OWN): MakeAppx pack /d `"$msix`" /p OneFPA.Desktop_$Version.msix"
Write-Output "NEXT (WI-0098-OWN): signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /a OneFPA.Desktop_$Version.msix"
Write-Output "This script has NOT signed anything: the EV certificate is an OWNER gate."
