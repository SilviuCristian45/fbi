<#
.SYNOPSIS
    Verifica sanatatea stack-ului de dev (containere, HTTP, RabbitMQ, index facial).
.DESCRIPTION
    Echivalentul nativ PowerShell pentru scripts/healthcheck.sh --dev.
    Iese cu cod 1 daca vreun serviciu sau endpoint critic are probleme.
.EXAMPLE
    scripts\healthcheck.ps1
#>
param([switch]$Help)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help) {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

Assert-Docker
Assert-EnvFile

$failed = 0

Write-Info "1. Verific containerele stack-ului dev..."
$services = @(Invoke-Compose config --services)
foreach ($s in $services) {
    $state = Get-ServiceState $s
    if ($state -eq 'missing') {
        Write-Host "  [FAIL] $s : lipseste containerul" -ForegroundColor Red
        $failed++
        continue
    }
    $status, $health, $restarts = $state -split '\|'
    if ($status -eq 'running' -and ($health -eq 'healthy' -or $health -eq 'none')) {
        Write-Host ("  [ OK ] {0,-12} status={1} health={2} restarts={3}" -f $s, $status, $health, $restarts) -ForegroundColor Green
    } else {
        Write-Host ("  [FAIL] {0,-12} status={1} health={2} restarts={3}" -f $s, $status, $health, $restarts) -ForegroundColor Red
        $failed++
    }
}

Write-Info "2. Verific endpoint-uri HTTP..."
$httpPort = Get-EnvValue 'DEV_HTTP_PORT'
$bePort   = Get-EnvValue 'DEV_BACKEND_PORT'
$faPort   = Get-EnvValue 'DEV_FILE_API_PORT'
$aiPort   = Get-EnvValue 'DEV_AI_PORT'

$checks = @(
    @{ Name = 'nginx';    Url = "http://127.0.0.1:$httpPort/nginx-health" },
    @{ Name = 'frontend'; Url = "http://127.0.0.1:$httpPort/" },
    @{ Name = 'backend';  Url = "http://127.0.0.1:$bePort/health" },
    @{ Name = 'file-api'; Url = "http://127.0.0.1:$faPort/health" },
    @{ Name = 'python-ai';Url = "http://127.0.0.1:$aiPort/health" }
)

foreach ($c in $checks) {
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri $c.Url -TimeoutSec 5
        Write-Host ("  [ OK ] {0,-12} HTTP {1} ({2})" -f $c.Name, $resp.StatusCode, $c.Url) -ForegroundColor Green
    } catch {
        Write-Host ("  [FAIL] {0,-12} {1} ({2})" -f $c.Name, $_.Exception.Message, $c.Url) -ForegroundColor Red
        $failed++
    }
}

Write-Info "3. Verific consumatorii RabbitMQ..."
$qOut = Invoke-Compose exec -T rabbitmq rabbitmqctl list_queues --no-table-headers name consumers 2>$null
if ($LASTEXITCODE -eq 0 -and $qOut) {
    foreach ($line in $qOut) {
        if ($line -match '^\s*(\S+)\s+(\d+)\s*$') {
            $qName = $Matches[1]; $consumers = [int]$Matches[2]
            if ($consumers -ge 1) {
                Write-Host ("  [ OK ] {0,-28} consumers={1}" -f $qName, $consumers) -ForegroundColor Green
            } else {
                Write-Host ("  [WARN] {0,-28} consumers=0" -f $qName) -ForegroundColor Yellow
            }
        }
    }
} else {
    Write-Attention "Nu am putut interoga cozile RabbitMQ."
}

Write-Info "4. Verific indexul facial..."
Test-FaceIndex

if ($failed -gt 0) {
    Exit-WithError "Healthcheck esuat ($failed probleme)."
}
Write-Ok "Healthcheck dev trecut complet."
