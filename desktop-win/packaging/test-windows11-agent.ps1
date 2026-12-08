<#
.SYNOPSIS
    Automated Windows 11 External PC Agent Verification Harness for OneFP&A Desktop (WI-0106).

.DESCRIPTION
    PowerShell 5.1 / 7+ compatible verification script intended to run on a Windows 11 PC.
    Writes temporary artifacts and reports to $env:TEMP (never dirtying the git repository)
    and outputs:
      - $env:TEMP\win11-verification-report.md
      - $env:TEMP\win11-verification-report.json
#>
[CmdletBinding()]
param(
    [string]$ReportDir = $env:TEMP
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$runStamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$workRoot = Join-Path $ReportDir "onefpa-win11-verify-$runStamp"
New-Item -ItemType Directory -Path $workRoot -Force | Out-Null

$checks = New-Object System.Collections.Generic.List[object]

function Add-CheckResult {
    param(
        [string]$Id,
        [string]$Title,
        [string]$Status,
        [string]$Details,
        [int]$DurationMs = 0
    )
    $checks.Add([pscustomobject]@{
        id         = $Id
        title      = $Title
        status     = $Status
        durationMs = $DurationMs
        details    = $Details
    })
    Write-Output "[$Status] $Id - $Title ($DurationMs ms): $Details"
}

function Invoke-TimedStep {
    param(
        [string]$Id,
        [string]$Title,
        [scriptblock]$Action
    )
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $detail = & $Action
        $sw.Stop()
        Add-CheckResult -Id $Id -Title $Title -Status 'PASS' -Details ([string]$detail) -DurationMs ([int]$sw.ElapsedMilliseconds)
        return $true
    }
    catch {
        $sw.Stop()
        Add-CheckResult -Id $Id -Title $Title -Status 'FAIL' -Details $_.Exception.Message -DurationMs ([int]$sw.ElapsedMilliseconds)
        return $false
    }
}

$makeAppxPath = $null

# 1. Prerequisites Check
$null = Invoke-TimedStep -Id 'WIN11-01' -Title 'Prerequisites (Node, npm, .NET 9, WebView2, Windows SDK)' -Action {
    $nodeVer = (& node -v).Trim()
    if ($nodeVer -notmatch '^v(\d+)\.(\d+)') {
        throw "Unable to parse node version: $nodeVer"
    }
    $major = [int]$Matches[1]
    $minor = [int]$Matches[2]
    if ($major -lt 20 -or ($major -eq 20 -and $minor -lt 20)) {
        throw "Node.js >= 20.20 required, found $nodeVer"
    }

    $npmVer = (& npm -v).Trim()
    $sdks = (& dotnet --list-sdks) -join "`n"
    if ($sdks -notmatch '(?m)^9\.0\.') {
        throw ".NET 9 SDK not detected in dotnet --list-sdks"
    }

    $wv2Guid = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $wv2Paths = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$wv2Guid",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$wv2Guid",
        "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$wv2Guid"
    )
    $wv2Found = $false
    foreach ($p in $wv2Paths) {
        if (Test-Path $p) {
            $wv2Found = $true
            break
        }
    }
    if (-not $wv2Found) {
        throw "Microsoft Edge WebView2 Evergreen Runtime not found in HKLM/HKCU registry."
    }

    $makeAppxCmd = Get-Command 'MakeAppx.exe' -ErrorAction SilentlyContinue
    if ($makeAppxCmd) {
        $script:makeAppxPath = $makeAppxCmd.Source
    }
    else {
        $kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
        if (Test-Path $kitsRoot) {
            $foundAppx = Get-ChildItem -Path $kitsRoot -Filter 'MakeAppx.exe' -Recurse -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -match '\\x64\\' } |
                Sort-Object FullName -Descending |
                Select-Object -First 1
            if ($foundAppx) { $script:makeAppxPath = $foundAppx.FullName }
        }
    }

    $sdkSummary = if ($script:makeAppxPath) { "MakeAppx=$script:makeAppxPath" } else { 'MakeAppx=NOT_INSTALLED (optional)' }
    return "node=$nodeVer, npm=$npmVer, dotnet=9.0 OK, WebView2=OK, $sdkSummary"
}

# 2. Web & Server Build
$null = Invoke-TimedStep -Id 'WIN11-02' -Title 'Web & TypeScript Server Build' -Action {
    Push-Location $repoRoot
    try {
        & npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci exited with $LASTEXITCODE" }
        & npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build exited with $LASTEXITCODE" }
        & npx tsc -p tsconfig.server.json
        if ($LASTEXITCODE -ne 0) { throw "tsc -p tsconfig.server.json exited with $LASTEXITCODE" }

        $distIndex = Join-Path $repoRoot 'dist\index.html'
        $serverEntry = Join-Path $repoRoot 'dist-server\server\index.js'
        if (-not (Test-Path $distIndex)) { throw "Missing web bundle $distIndex" }
        if (-not (Test-Path $serverEntry)) { throw "Missing compiled server entrypoint $serverEntry" }
        return "Built dist\index.html and dist-server\server\index.js"
    }
    finally {
        Pop-Location
    }
}

# 3. .NET 9 Build & xUnit Tests
$null = Invoke-TimedStep -Id 'WIN11-03' -Title '.NET 9 Solution Build & xUnit Parity Tests' -Action {
    $slnPath = Join-Path $repoRoot 'desktop-win\OneFPA.Desktop.sln'
    $trxDir = Join-Path $workRoot 'trx'
    New-Item -ItemType Directory -Path $trxDir -Force | Out-Null

    & dotnet restore $slnPath
    if ($LASTEXITCODE -ne 0) { throw "dotnet restore exited with $LASTEXITCODE" }
    & dotnet build $slnPath -c Release --no-restore
    if ($LASTEXITCODE -ne 0) { throw "dotnet build exited with $LASTEXITCODE" }
    & dotnet test $slnPath -c Release --no-build --logger "trx;LogFileName=onefpa.trx" --results-directory $trxDir
    if ($LASTEXITCODE -ne 0) { throw "dotnet test exited with $LASTEXITCODE" }

    return "Solution built and tested green; TRX saved under $trxDir"
}

# 4. Compute Bridge Native Parity
$null = Invoke-TimedStep -Id 'WIN11-04' -Title 'Native OneFPA.Compute Bridge Parity (Vitest)' -Action {
    $computeOut = Join-Path $workRoot 'compute-pub'
    New-Item -ItemType Directory -Path $computeOut -Force | Out-Null
    $computeProj = Join-Path $repoRoot 'desktop-win\OneFPA.Compute\OneFPA.Compute.csproj'
    & dotnet publish $computeProj -c Release -o $computeOut
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish exited with $LASTEXITCODE" }

    $bridgeExe = Join-Path $computeOut 'OneFPA.Compute.exe'
    if (-not (Test-Path $bridgeExe)) { throw "Published compute executable missing at $bridgeExe" }

    Push-Location $repoRoot
    $prevBridge = $env:ONEFPA_DOTNET_BRIDGE
    try {
        $env:ONEFPA_DOTNET_BRIDGE = $bridgeExe
        & npx vitest run server/compute/dotnetBridge.test.ts
        if ($LASTEXITCODE -ne 0) { throw "dotnetBridge.test.ts failed with $LASTEXITCODE" }
        return "Verified ONEFPA_DOTNET_BRIDGE=$bridgeExe against server/compute/dotnetBridge.test.ts"
    }
    finally {
        $env:ONEFPA_DOTNET_BRIDGE = $prevBridge
        Pop-Location
    }
}

# 5. Bundle Packaging & Sidecar Loopback Smoke
$bundleOut = Join-Path $workRoot 'bundle-out'
$msixDir = Join-Path $bundleOut 'msix'

$null = Invoke-TimedStep -Id 'WIN11-05' -Title 'Windows Bundle Layout & Sidecar Loopback Smoke' -Action {
    $packScript = Join-Path $PSScriptRoot 'build-windows-bundle.ps1'
    & $packScript -OutDir $bundleOut -SkipTests
    if ($LASTEXITCODE -ne 0) { throw "build-windows-bundle.ps1 exited with $LASTEXITCODE" }

    $portableDir = Join-Path $bundleOut 'portable'
    $requiredPaths = @(
        (Join-Path $portableDir 'package.json'),
        (Join-Path $portableDir 'server\server\index.js'),
        (Join-Path $portableDir 'dist\index.html'),
        (Join-Path $portableDir 'db\migrations'),
        (Join-Path $msixDir 'Assets\StoreLogo.png'),
        (Join-Path $msixDir 'Assets\Square150x150Logo.png'),
        (Join-Path $msixDir 'Assets\Square44x44Logo.png'),
        (Join-Path $msixDir 'Assets\Wide310x150Logo.png')
    )
    foreach ($reqPath in $requiredPaths) {
        if (-not (Test-Path $reqPath)) { throw "Required packaged path missing: $reqPath" }
    }

    $tempData = Join-Path $workRoot 'pglite-data'
    New-Item -ItemType Directory -Path $tempData -Force | Out-Null

    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $desktopToken = ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = (Get-Command node).Source
    $psi.WorkingDirectory = $portableDir
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.ArgumentList.Add((Join-Path $portableDir 'server\server\index.js'))
    $psi.EnvironmentVariables['ONEFPA_DESKTOP_MODE'] = '1'
    $psi.EnvironmentVariables['ONEFPA_DESKTOP_TOKEN'] = $desktopToken
    $psi.EnvironmentVariables['ONEFPA_DATA_DIR'] = $tempData
    $psi.EnvironmentVariables['PORT'] = '0'
    $psi.EnvironmentVariables['HOST'] = '127.0.0.1'
    $psi.EnvironmentVariables['NODE_ENV'] = 'production'

    $proc = [System.Diagnostics.Process]::Start($psi)
    $readyUrl = $null
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline -and -not $proc.HasExited) {
        $line = $proc.StandardOutput.ReadLine()
        if ($null -ne $line -and $line.StartsWith('ONEFPA_READY_URL=')) {
            $readyUrl = $line.Substring('ONEFPA_READY_URL='.Length).Trim()
            break
        }
    }
    if (-not $readyUrl) {
        $stderr = $proc.StandardError.ReadToEnd()
        if (-not $proc.HasExited) { $proc.Kill() }
        throw "Sidecar did not emit ONEFPA_READY_URL. stderr=$stderr"
    }

    try {
        $healthResp = Invoke-WebRequest -Uri "$readyUrl/healthz" -UseBasicParsing
        if ($healthResp.StatusCode -ne 200) { throw "Expected 200 from /healthz, got $($healthResp.StatusCode)" }

        $unauthCode = 0
        try {
            $null = Invoke-WebRequest -Uri "$readyUrl/api/session/workspace" -UseBasicParsing
            $unauthCode = 200
        }
        catch {
            if ($_.Exception.Response) {
                $unauthCode = [int]$_.Exception.Response.StatusCode
            }
        }
        if ($unauthCode -ne 401) { throw "Expected 401 on unauthenticated loopback API call, got $unauthCode" }

        $authResp = Invoke-WebRequest -Uri "$readyUrl/api/session/workspace" -Headers @{ 'X-OneFPA-Desktop-Token' = $desktopToken } -UseBasicParsing
        if ($authResp.StatusCode -ne 200) { throw "Expected 200 with X-OneFPA-Desktop-Token, got $($authResp.StatusCode)" }
    }
    finally {
        $proc.StandardInput.WriteLine('ONEFPA_SHUTDOWN')
        $proc.StandardInput.Flush()
        $proc.StandardInput.Close()
        if (-not $proc.WaitForExit(10000)) {
            $proc.Kill()
            throw 'Sidecar failed to exit cleanly on ONEFPA_SHUTDOWN'
        }
        if ($proc.ExitCode -ne 0) {
            throw "Sidecar exited with code $($proc.ExitCode)"
        }
    }

    $dbFiles = Get-ChildItem -Path $tempData -Recurse -File | Where-Object { $_.Length -gt 0 }
    if ($dbFiles.Count -eq 0) { throw "Expected non-empty PGLite files in $tempData" }

    return "Sidecar ready at $readyUrl; /healthz=200, unauth=401, token=200, clean exit 0, PGLite files=$($dbFiles.Count)"
}

# 6. Optional Unsigned MSIX Dry-Run
if ($script:makeAppxPath -and (Test-Path $msixDir)) {
    $null = Invoke-TimedStep -Id 'WIN11-06' -Title 'Optional Unsigned MSIX Pack Dry-Run' -Action {
        $unsignedMsix = Join-Path $bundleOut 'OneFPA.unsigned.msix'
        & $script:makeAppxPath pack /o /d $msixDir /p $unsignedMsix
        if ($LASTEXITCODE -ne 0) { throw "MakeAppx pack exited with $LASTEXITCODE" }
        if (-not (Test-Path $unsignedMsix)) { throw "MSIX archive was not written to $unsignedMsix" }
        return "Created unsigned MSIX dry-run package at $unsignedMsix (signing still requires WI-0098-OWN EV cert)"
    }
}
else {
    Add-CheckResult -Id 'WIN11-06' -Title 'Optional Unsigned MSIX Pack Dry-Run' -Status 'WARN_SKIPPED_OPTIONAL' -Details 'MakeAppx.exe (Windows 10/11 SDK) not installed on host; skipped optional MSIX dry-run.' -DurationMs 0
}

# Write reports outside git checkout
$jsonReportPath = Join-Path $ReportDir 'win11-verification-report.json'
$mdReportPath = Join-Path $ReportDir 'win11-verification-report.md'
$failedCount = ($checks | Where-Object { $_.status -eq 'FAIL' }).Count

$summaryObj = [pscustomobject]@{
    generatedUtc = (Get-Date).ToUniversalTime().ToString('o')
    repoRoot     = $repoRoot
    workRoot     = $workRoot
    failedCount  = $failedCount
    checks       = $checks
}
$summaryObj | ConvertTo-Json -Depth 6 | Set-Content -Path $jsonReportPath -Encoding UTF8

$mdLines = New-Object System.Collections.Generic.List[string]
$mdLines.Add('# OneFP&A Windows 11 Verification Report')
$mdLines.Add('')
$mdLines.Add("- **Generated UTC**: $($summaryObj.generatedUtc)")
$mdLines.Add("- **Work Directory**: $workRoot")
$mdLines.Add("- **Failed Checks**: $failedCount")
$mdLines.Add('')
$mdLines.Add('| Check | Title | Status | Duration (ms) | Details |')
$mdLines.Add('|---|---|---|---:|---|')
foreach ($c in $checks) {
    $safeDetails = ([string]$c.details).Replace('|', '/').Replace("`r", ' ').Replace("`n", ' ')
    $mdLines.Add("| $($c.id) | $($c.title) | $($c.status) | $($c.durationMs) | $safeDetails |")
}
$mdLines | Set-Content -Path $mdReportPath -Encoding UTF8

Write-Output "Markdown report saved to: $mdReportPath"
Write-Output "JSON report saved to:     $jsonReportPath"

if ($failedCount -gt 0) {
    exit 1
}
exit 0
