<#
.SYNOPSIS
    Deschide un shell interactiv (sau ruleaza o comanda) intr-un container din stack-ul de dev.
.PARAMETER Service
    Numele serviciului: backend, frontend, python-ai, file-api, nginx, db, keycloak, rabbitmq, minio.
.PARAMETER Command
    Comanda optionala de rulat in container (fara ea deschide bash/sh interactiv).
.EXAMPLE
    scripts\service-shell.ps1 backend
.EXAMPLE
    scripts\service-shell.ps1 nginx nginx -t
.EXAMPLE
    scripts\service-shell.ps1 python-ai ls -la /data/face-index
#>
param(
    [Parameter(Position = 0)]
    [string]$Service,
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
    [string[]]$Command = @(),
    [switch]$Help
)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help -or -not $Service) {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

Assert-Docker
Assert-EnvFile

$cid = Invoke-Compose ps -q $Service | Select-Object -First 1
if (-not $cid) { Exit-WithError "Serviciul '$Service' nu ruleaza." }

if ($Command.Count -gt 0) {
    Invoke-Compose exec $Service @Command
    exit $LASTEXITCODE
}

Write-Info "Conectare la '$Service'..."
Invoke-Compose exec -T $Service sh -c 'command -v bash >/dev/null 2>&1' 2>$null
if ($LASTEXITCODE -eq 0) {
    Invoke-Compose exec $Service bash
} else {
    Invoke-Compose exec $Service sh
}
