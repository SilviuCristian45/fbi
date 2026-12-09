<#
.SYNOPSIS
    Afiseaza configurarea si starea curenta a sistemului care ruleaza (dev).
.DESCRIPTION
    Afiseaza un snapshot complet: mediu, Git, URL-uri/porturi active, containere,
    consum CPU/RAM (docker stats), numar randuri din PostgreSQL, cozi RabbitMQ si
    starea indexului facial.
.PARAMETER NoStats
    Sari peste docker stats (rulare mai rapida).
.EXAMPLE
    scripts\status.ps1
.EXAMPLE
    scripts\status.ps1 -NoStats
#>
param(
    [switch]$NoStats,
    [switch]$Help
)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help) {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

Assert-Docker
Assert-EnvFile

$proj = Get-EnvValue 'COMPOSE_PROJECT_NAME'
$gitBranch = (git -C $script:RootDir rev-parse --abbrev-ref HEAD 2>$null)
$gitSha = (git -C $script:RootDir rev-parse --short HEAD 2>$null)

Write-Host "`n=== CONFIGURARE SISTEM (dev) ===" -ForegroundColor White
Write-Host "  Proiect Compose : $proj"
Write-Host "  Git             : $gitBranch @ $gitSha"
Write-Host "  Aplicatia       : $(Get-EnvValue 'PUBLIC_URL')"
Write-Host "  Swagger backend : http://localhost:$(Get-EnvValue 'DEV_BACKEND_PORT')/swagger"
Write-Host "  Keycloak admin  : http://localhost:$(Get-EnvValue 'DEV_KEYCLOAK_PORT')/admin/"
Write-Host "  RabbitMQ UI     : http://localhost:$(Get-EnvValue 'DEV_RABBITMQ_MGMT_PORT')"
Write-Host "  MinIO/Silo UI   : http://localhost:$(Get-EnvValue 'DEV_MINIO_CONSOLE_PORT')"
Write-Host "  Postgres        : localhost:$(Get-EnvValue 'DEV_DB_PORT') (db=$(Get-EnvValue 'DB_NAME'))"

Write-Host "`n=== CONTAINERE ===" -ForegroundColor White
Invoke-Compose ps --format "table {{.Name}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"

if (-not $NoStats) {
    $cids = @(Invoke-Compose ps -q 2>$null | Where-Object { $_ })
    if ($cids.Count -gt 0) {
        Write-Host "`n=== RESURSE (CPU / RAM) ===" -ForegroundColor White
        & docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}" @cids
    }
}

Write-Host "`n=== BAZA DE DATE (PostgreSQL) ===" -ForegroundColor White
$dbUser = Get-EnvValue 'DB_USER'
$dbName = Get-EnvValue 'DB_NAME'
$sql = 'SELECT (SELECT count(*) FROM "WantedPersons") AS wanted_persons, (SELECT count(*) FROM "WantedImages") AS wanted_images, (SELECT count(*) FROM "LocationWantedPersons") AS sightings, (SELECT count(*) FROM "PersonMatchResults") AS ai_matches, (SELECT count(*) FROM "Users") AS local_users;'
$sql | Invoke-Compose exec -T db psql -U $dbUser -d $dbName 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Attention "Nu pot interoga baza de date (db nu ruleaza sau schema nu e initializata)."
}

Write-Host "`n=== COZI RABBITMQ ===" -ForegroundColor White
Invoke-Compose exec -T rabbitmq rabbitmqctl list_queues name messages consumers 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Attention "Nu pot interoga RabbitMQ."
}

Write-Host "`n=== INDEX FACIAL ===" -ForegroundColor White
Test-FaceIndex
