<#
.SYNOPSIS
    Vizualizeaza si valideaza variabilele de mediu (.env sau env-ul live din containere).
.DESCRIPTION
    Afiseaza variabilele din .env cu parolele/secretele mascate implicit, permite
    inspectia variabilelor injectate efectiv intr-un container, comparatia cu
    .env.example si verificarea conflictelor de porturi pe host.
.PARAMETER ShowSecrets
    Afiseaza valorile complete (implicit cheile cu PASSWORD/SECRET/KEY/TOKEN sunt mascate).
.PARAMETER Service
    Afiseaza variabilele runtime din containerul specificat (ex. backend, python-ai).
.PARAMETER Diff
    Compara cheile din .env cu .env.example (chei lipsa si suplimentare).
.PARAMETER Ports
    Verifica starea porturilor DEV_*_PORT pe host (LIBER / IN UZ + procesul).
.EXAMPLE
    scripts\env-inspect.ps1
.EXAMPLE
    scripts\env-inspect.ps1 -Service backend
.EXAMPLE
    scripts\env-inspect.ps1 -Diff
.EXAMPLE
    scripts\env-inspect.ps1 -Ports
#>
param(
    [switch]$ShowSecrets,
    [string]$Service,
    [switch]$Diff,
    [switch]$Ports,
    [switch]$Help
)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help) {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

Assert-EnvFile

function Format-MaskedValue([string]$Key, [string]$Val) {
    if ($ShowSecrets) { return $Val }
    if ($Key -match '(?i)(PASSWORD|PASS|SECRET|KEY|TOKEN|CONNECTION)') {
        if (-not $Val) { return '(gol)' }
        if ($Val.Length -le 4) { return '****' }
        return '****' + $Val.Substring($Val.Length - 4)
    }
    return $Val
}

if ($Service) {
    Assert-Docker
    Write-Info "Variabile runtime in containerul '$Service':"
    $cid = Invoke-Compose ps -q $Service | Select-Object -First 1
    if (-not $cid) { Exit-WithError "Containerul '$Service' nu ruleaza." }
    $lines = docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $cid | Where-Object { $_ -match '=' } | Sort-Object
    foreach ($line in $lines) {
        $idx = $line.IndexOf('=')
        $k = $line.Substring(0, $idx)
        $v = $line.Substring($idx + 1)
        Write-Host ("  {0,-38} = {1}" -f $k, (Format-MaskedValue $k $v))
    }
    exit 0
}

if ($Diff) {
    $exampleFile = Join-Path $script:RootDir '.env.example'
    if (-not (Test-Path $exampleFile)) { Exit-WithError "Nu gasesc .env.example." }
    Write-Info "Compar .env cu .env.example:"
    $envKeys = @(Get-Content $script:EnvFile | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' } | ForEach-Object { ($_ -split '=', 2)[0] } | Sort-Object -Unique)
    $exKeys  = @(Get-Content $exampleFile    | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' } | ForEach-Object { ($_ -split '=', 2)[0] } | Sort-Object -Unique)

    $missing = @($exKeys | Where-Object { $_ -notin $envKeys })
    $extra   = @($envKeys | Where-Object { $_ -notin $exKeys })

    if ($missing.Count -eq 0) { Write-Ok "Nicio cheie lipsa fata de .env.example." }
    else {
        Write-Attention "Chei prezente in .env.example dar lipsa din .env:"
        foreach ($k in $missing) { Write-Host "    - $k" -ForegroundColor Yellow }
    }

    if ($extra.Count -eq 0) { Write-Ok "Nicio cheie suplimentara necunoscuta." }
    else {
        Write-Info "Chei suplimentare in .env (nu sunt in .env.example):"
        foreach ($k in $extra) { Write-Host "    + $k" }
    }
    exit 0
}

if ($Ports) {
    Write-Info "Verific porturile DEV_*_PORT din .env:"
    $listening = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue
    foreach ($line in Get-Content $script:EnvFile) {
        if ($line -match '^(DEV_[A-Z0-9_]+_PORT)=') {
            $k = $Matches[1]
            $p = [int](Get-EnvValue $k)
            $hit = $listening | Where-Object { $_.LocalPort -eq $p } | Select-Object -First 1
            if ($hit) {
                $proc = (Get-Process -Id $hit.OwningProcess -ErrorAction SilentlyContinue).ProcessName
                Write-Host ("  {0,-28} : {1,-6} [IN UZ - PID {2} {3}]" -f $k, $p, $hit.OwningProcess, $proc) -ForegroundColor Yellow
            } else {
                $tcp = New-Object System.Net.Sockets.TcpClient
                $iar = $tcp.BeginConnect('127.0.0.1', $p, $null, $null)
                $connected = $iar.AsyncWaitHandle.WaitOne(200, $false) -and $tcp.Connected
                $tcp.Close()
                if ($connected) {
                    Write-Host ("  {0,-28} : {1,-6} [IN UZ - 127.0.0.1 / Docker]" -f $k, $p) -ForegroundColor Yellow
                } else {
                    Write-Host ("  {0,-28} : {1,-6} [LIBER]" -f $k, $p) -ForegroundColor Green
                }
            }
        }
    }
    exit 0
}

$modeText = if ($ShowSecrets) { 'VIZIBILE' } else { 'mascate; foloseste -ShowSecrets' }
Write-Info "Variabile din .env (secrete $modeText):"
foreach ($line in Get-Content $script:EnvFile) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith('#') -or -not $t.Contains('=')) { continue }
    $k = ($t -split '=', 2)[0].Trim()
    $v = Get-EnvValue $k
    Write-Host ("  {0,-32} = {1}" -f $k, (Format-MaskedValue $k $v))
}
