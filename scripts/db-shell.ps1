<#
.SYNOPSIS
    Utilitar PostgreSQL pentru stack-ul de dev: psql interactiv, query rapid, tabele si migratii.
.PARAMETER Keycloak
    Conecteaza-te la baza Keycloak (implicit: baza aplicatiei DB_NAME).
.PARAMETER Tables
    Afiseaza tabelele, numarul estimat de randuri si dimensiunea pe disc.
.PARAMETER Migrations
    Afiseaza migratiile aplicate (TypeORM si EF Core legacy).
.PARAMETER Query
    Ruleaza un query SQL si iese.
.EXAMPLE
    scripts\db-shell.ps1
.EXAMPLE
    scripts\db-shell.ps1 -Tables
.EXAMPLE
    scripts\db-shell.ps1 -Migrations
.EXAMPLE
    scripts\db-shell.ps1 -Query 'SELECT count(*) FROM "WantedPersons";'
#>
param(
    [switch]$Keycloak,
    [switch]$Tables,
    [switch]$Migrations,
    [string]$Query,
    [switch]$Help
)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help) {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

Assert-Docker
Assert-EnvFile

$dbUser = Get-EnvValue 'DB_USER'
$targetDb = if ($Keycloak) { Get-EnvValue 'KEYCLOAK_DB_NAME' } else { Get-EnvValue 'DB_NAME' }

if ($Tables) {
    Write-Info "Tabele si dimensiuni in '$targetDb':"
    $sql = "SELECT relname AS table_name, n_live_tup AS est_rows, pg_size_pretty(pg_total_relation_size(relid)) AS total_size FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC;"
    Invoke-Compose exec -T db psql -U $dbUser -d $targetDb -c $sql
    exit $LASTEXITCODE
}

if ($Migrations) {
    Write-Info "Migratii TypeORM (tabelul migrations):"
    Invoke-Compose exec -T db psql -U $dbUser -d $targetDb -c "SELECT id, timestamp, name FROM migrations ORDER BY id;" 2>$null
    if ($LASTEXITCODE -ne 0) { Write-Attention "Tabelul TypeORM 'migrations' nu exista inca." }

    Write-Info "Migratii EF Core legacy (tabelul __EFMigrationsHistory):"
    'SELECT "MigrationId", "ProductVersion" FROM "__EFMigrationsHistory" ORDER BY "MigrationId";' | Invoke-Compose exec -T db psql -U $dbUser -d $targetDb 2>$null
    if ($LASTEXITCODE -ne 0) { Write-Attention "Tabelul EF Core '__EFMigrationsHistory' nu exista." }
    exit 0
}

if ($Query) {
    $Query | Invoke-Compose exec -T db psql -U $dbUser -d $targetDb
    exit $LASTEXITCODE
}

Write-Info "Deschid psql pe '$targetDb' (user=$dbUser). Tasteaza \q pentru iesire."
Invoke-Compose exec db psql -U $dbUser -d $targetDb
