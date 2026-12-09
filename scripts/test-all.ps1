<#
.SYNOPSIS
    Ruleaza suita de verificari locale inainte de commit/push.
.DESCRIPTION
    1. Backend NestJS: npm test + npm run build
    2. Frontend Next.js: npm run lint
    3. Docker Compose: validare configuratii (dev + fallback .NET)
    4. Documentatie: build HTML (docs/tools/build-docs.mjs)
.PARAMETER SkipBackend
    Sari peste testele/build-ul fbi-backend-nestjs.
.PARAMETER SkipFrontend
    Sari peste lint-ul fbi-frontend.
.PARAMETER SkipCompose
    Sari peste validarea docker compose config.
.PARAMETER SkipDocs
    Sari peste build-ul documentatiei HTML.
.EXAMPLE
    scripts\test-all.ps1
.EXAMPLE
    scripts\test-all.ps1 -SkipFrontend
#>
param(
    [switch]$SkipBackend,
    [switch]$SkipFrontend,
    [switch]$SkipCompose,
    [switch]$SkipDocs,
    [switch]$Help
)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help) {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

if (-not $SkipBackend) {
    Write-Info "[1/4] Backend NestJS: npm test & npm run build"
    Push-Location (Join-Path $script:RootDir 'fbi-backend-nestjs')
    try {
        npm test
        if ($LASTEXITCODE -ne 0) { Exit-WithError "Testele backend NestJS au esuat." }
        npm run build
        if ($LASTEXITCODE -ne 0) { Exit-WithError "Build-ul backend NestJS a esuat." }
    } finally { Pop-Location }
    Write-Ok "Backend NestJS OK"
}

if (-not $SkipFrontend) {
    Write-Info "[2/4] Frontend Next.js: npm run lint"
    Push-Location (Join-Path $script:RootDir 'fbi-frontend')
    try {
        npm run lint
        if ($LASTEXITCODE -ne 0) { Exit-WithError "Lint-ul frontend a esuat." }
    } finally { Pop-Location }
    Write-Ok "Frontend lint OK"
}

if (-not $SkipCompose) {
    Write-Info "[3/4] Docker Compose: validare configuratii"
    Assert-Docker
    $envSrc = if (Test-Path $script:EnvFile) { $script:EnvFile } else { Join-Path $script:RootDir '.env.example' }
    docker compose --project-directory $script:RootDir `
        -f (Join-Path $script:RootDir 'docker-compose.yaml') `
        -f (Join-Path $script:RootDir 'docker-compose.build.yml') `
        -f (Join-Path $script:RootDir 'docker-compose.dev.yml') `
        --env-file $envSrc config --quiet
    if ($LASTEXITCODE -ne 0) { Exit-WithError "Configuratia Docker Compose (NestJS) e invalida." }

    docker compose --project-directory $script:RootDir `
        -f (Join-Path $script:RootDir 'docker-compose.yaml') `
        -f (Join-Path $script:RootDir 'docker-compose.build.yml') `
        -f (Join-Path $script:RootDir 'docker-compose.dev.yml') `
        -f (Join-Path $script:RootDir 'docker-compose.dotnet.yml') `
        --env-file $envSrc config --quiet
    if ($LASTEXITCODE -ne 0) { Exit-WithError "Configuratia Docker Compose (dotnet fallback) e invalida." }
    Write-Ok "Docker Compose OK"
}

if (-not $SkipDocs) {
    Write-Info "[4/4] Documentatie: build HTML"
    $null = node (Join-Path $script:RootDir 'docs\tools\build-docs.mjs')
    if ($LASTEXITCODE -ne 0) { Exit-WithError "Build-ul documentatiei HTML a esuat." }
    Write-Ok "Documentatie HTML OK"
}

Write-Ok "Toate verificarile au trecut!"
