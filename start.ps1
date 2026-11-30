$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

if (-not (Test-Path ".\.env")) {
    throw "Missing .env file. Copy .env.example to .env and set GC_PROJECT_KEY and GEMINI_API_KEY."
}

if (-not (Test-Path ".\gg.exe")) {
    throw "Missing gg.exe in project root. Install it with: iwr https://grft.dev/get | iex (select Graftcode Gateway)."
}

foreach ($line in (Get-Content ".\.env")) {
    if ($line -match "^\s*([^#=]+?)\s*=\s*(.*)\s*$") {
        [Environment]::SetEnvironmentVariable($matches[1], $matches[2], "Process")
    }
}

$GgPort = if ($env:GG_PORT) { $env:GG_PORT } else { "8080" }
$GgHttpPort = if ($env:GG_HTTP_PORT) { $env:GG_HTTP_PORT } else { "8081" }
$UiPort = if ($env:AGENT_UI_PORT) { $env:AGENT_UI_PORT } else { "3000" }

if (-not (Test-Path ".\backend-ops\dist\index.js")) {
    Write-Host "Building backend-ops..." -ForegroundColor Cyan
    Push-Location ".\backend-ops"
    npm install
    npm run build
    Pop-Location
}

if (-not (Test-Path ".\agent-app\dist\server.js")) {
    Write-Host "Building agent-app..." -ForegroundColor Cyan
    Push-Location ".\agent-app"
    npm install
    npm run build
    Pop-Location
}

Write-Host "Starting Graftcode Gateway on port $GgPort (HTTP $GgHttpPort)..." -ForegroundColor Green
$GatewayProc = Start-Process -FilePath ".\gg.exe" -ArgumentList @(
    "--runtime", "nodejs",
    "--modules", ".\backend-ops",
    "--projectKey", $env:GC_PROJECT_KEY,
    "--port", $GgPort,
    "--httpPort", $GgHttpPort,
    "--gatewayName", "ops-incident-mcp",
    "--corsAllowedOrigins=*"
) -PassThru -NoNewWindow

try {
    Write-Host "Waiting for Graftcode Gateway /status..." -ForegroundColor Cyan
    $Ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:$GgPort/status" -TimeoutSec 2
            if ($resp.StatusCode -eq 200) {
                $Ready = $true
                break
            }
        } catch {}
        Start-Sleep -Milliseconds 500
    }

    if (-not $Ready) {
        throw "Graftcode Gateway did not become ready on port $GgPort."
    }

    Write-Host "Graftcode Vision: http://localhost:$GgPort/GV" -ForegroundColor Yellow
    Write-Host "Graftcode MCP:    http://localhost:$GgPort/mcp" -ForegroundColor Yellow
    Write-Host "OpsPulse UI:      http://localhost:$UiPort" -ForegroundColor Green
    Write-Host "Press Ctrl+C to stop both services." -ForegroundColor DarkGray

    Set-Location ".\agent-app"
    node dist/server.js
}
finally {
    if ($GatewayProc -and -not $GatewayProc.HasExited) {
        Stop-Process -Id $GatewayProc.Id -Force
    }
}
