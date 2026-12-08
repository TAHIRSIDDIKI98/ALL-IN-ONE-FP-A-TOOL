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
    [string]$OutDir = '',
    [switch]$SkipTests,
    [switch]$IncludeNodeModules
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$staging = if ([string]::IsNullOrWhiteSpace($OutDir)) { Join-Path $PSScriptRoot 'staging' } else { $OutDir }
$portable = Join-Path $staging 'portable'
$msix = Join-Path $staging 'msix'
$copyNodeModules = if ($PSBoundParameters.ContainsKey('IncludeNodeModules')) { [bool]$IncludeNodeModules } else { $true }

function Assert-LastExit([string]$what) {
    if ($LASTEXITCODE -ne 0) { throw "STEP_FAILED: $what exited with $LASTEXITCODE." }
}

if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
New-Item -ItemType Directory -Path $staging -Force | Out-Null

Push-Location $root
try {
    Write-Output "== 1/6 node dependencies"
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
}
finally {
    Pop-Location
}

Write-Output "== 5/6 assemble portable layout"
New-Item -ItemType Directory -Path $portable -Force | Out-Null
Copy-Item (Join-Path $staging 'bin-host\*') $portable -Recurse
New-Item -ItemType Directory -Path (Join-Path $portable 'compute') -Force | Out-Null
Copy-Item (Join-Path $staging 'bin-compute\*') (Join-Path $portable 'compute') -Recurse
New-Item -ItemType Directory -Path (Join-Path $portable 'dist') -Force | Out-Null
Copy-Item (Join-Path $root 'dist\*') (Join-Path $portable 'dist') -Recurse
New-Item -ItemType Directory -Path (Join-Path $portable 'server') -Force | Out-Null
Copy-Item (Join-Path $root 'dist-server\*') (Join-Path $portable 'server') -Recurse
Copy-Item -Force (Join-Path $root 'package.json') (Join-Path $portable 'package.json')
if ($copyNodeModules) {
    New-Item -ItemType Directory -Path (Join-Path $portable 'node_modules') -Force | Out-Null
    Copy-Item (Join-Path $root 'node_modules\*') (Join-Path $portable 'node_modules') -Recurse
}
New-Item -ItemType Directory -Path (Join-Path $portable 'db\migrations') -Force | Out-Null
Copy-Item (Join-Path $root 'db\migrations\*') (Join-Path $portable 'db\migrations') -Recurse

Write-Output "== 6/6 bundle Node runtime ($NodeVersion)"
$nodeFile = "node-v$NodeVersion-win-x64.zip"
$nodeZip = Join-Path $staging $nodeFile
$shaFile = Join-Path $staging 'SHASUMS256.txt'
Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/$nodeFile" -OutFile $nodeZip
Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" -OutFile $shaFile
$expectedLine = Get-Content $shaFile | Where-Object { $_ -match "\s+$([regex]::Escape($nodeFile))$" } | Select-Object -First 1
if (-not $expectedLine) { throw "NODE_CHECKSUM_MISSING: $nodeFile not found in SHASUMS256.txt" }
$expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
$actualHash = (Get-FileHash $nodeZip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $expectedHash) {
    throw "NODE_CHECKSUM_MISMATCH: expected $expectedHash got $actualHash for $nodeFile"
}
Expand-Archive -Path $nodeZip -DestinationPath (Join-Path $staging 'node-raw') -Force
New-Item -ItemType Directory -Path (Join-Path $portable 'node') -Force | Out-Null
Copy-Item (Join-Path $staging "node-raw\node-v$NodeVersion-win-x64\node.exe") (Join-Path $portable 'node\node.exe')

# MSIX payload mirrors the portable tree and adds the manifest + assets.
New-Item -ItemType Directory -Path $msix -Force | Out-Null
Copy-Item (Join-Path $portable '*') $msix -Recurse
New-Item -ItemType Directory -Path (Join-Path $msix 'Assets') -Force | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'Assets\*') (Join-Path $msix 'Assets') -Recurse -Force
Copy-Item (Join-Path $PSScriptRoot 'Package.appxmanifest') (Join-Path $msix 'AppxManifest.xml') -Force
New-Item -ItemType Directory -Path (Join-Path $staging 'Assets') -Force | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'Assets\*') (Join-Path $staging 'Assets') -Recurse -Force
Copy-Item (Join-Path $PSScriptRoot 'Package.appxmanifest') (Join-Path $staging 'Package.appxmanifest') -Force
(Get-Content (Join-Path $msix 'AppxManifest.xml')) -replace 'Version="1\.0\.0\.0"', "Version=`"$Version`"" |
    Set-Content (Join-Path $msix 'AppxManifest.xml')

Write-Output "STATUS=BUILT_UNSIGNED portable=$portable msix=$msix version=$Version"
Write-Output "NEXT (WI-0098-OWN): MakeAppx pack /d `"$msix`" /p OneFPA.Desktop_$Version.msix"
Write-Output "NEXT (WI-0098-OWN): signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /a OneFPA.Desktop_$Version.msix"
Write-Output "This script has NOT signed anything: the EV certificate is an OWNER gate."
