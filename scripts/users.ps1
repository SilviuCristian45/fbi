<#
.SYNOPSIS
    Administreaza utilizatorii Keycloak din stack-ul de dev (list, create, delete, set-role, reset-password).
.DESCRIPTION
    Foloseste service account-ul clientului (client_credentials) configurat in .env
    pentru a apela Keycloak Admin REST API fara sa fie nevoie de interfata web.
.PARAMETER Action
    Actiunea: list | create | delete | set-role | reset-password
.PARAMETER Username
    Numele utilizatorului (pentru create, delete, set-role, reset-password).
.PARAMETER Email
    Adresa de email (pentru create).
.PARAMETER Password
    Parola (pentru create sau reset-password).
.PARAMETER Role
    Rolul in realm: USER (implicit) sau ADMIN (pentru create sau set-role).
.PARAMETER Yes
    Nu cere confirmare interactiva (la delete).
.EXAMPLE
    scripts\users.ps1 list
.EXAMPLE
    scripts\users.ps1 create -Username ion -Email ion@exemplu.ro -Password "Parola123!" -Role ADMIN
.EXAMPLE
    scripts\users.ps1 set-role -Username ion -Role USER
.EXAMPLE
    scripts\users.ps1 reset-password -Username ion -Password "ParolaNoua456!"
.EXAMPLE
    scripts\users.ps1 delete -Username ion -Yes
#>
param(
    [Parameter(Position = 0)]
    [ValidateSet('list', 'create', 'delete', 'set-role', 'reset-password', 'help')]
    [string]$Action = 'help',
    [string]$Username,
    [string]$Email,
    [string]$Password,
    [ValidateSet('USER', 'ADMIN')]
    [string]$Role = 'USER',
    [switch]$Yes,
    [switch]$Help
)

. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($Help -or $Action -eq 'help') {
    Get-Help $PSCommandPath -Detailed
    exit 0
}

Assert-EnvFile

$realm = Get-EnvValue 'KEYCLOAK_REALM'
$kcAdmin = Get-EnvValue 'KEYCLOAK_ADMIN'
$kcAdminPass = Get-EnvValue 'KEYCLOAK_ADMIN_PASSWORD'
$clientId = Get-EnvValue 'KEYCLOAK_CLIENT_ID'
$clientSecret = Get-EnvValue 'KEYCLOAK_CLIENT_SECRET'
$kcPort = Get-EnvValue 'DEV_KEYCLOAK_PORT'
if (-not $kcPort) { $kcPort = '18080' }

$kcBase = "http://127.0.0.1:$kcPort"
$adminBase = "$kcBase/admin/realms/$realm"

function Get-KcToken {
    if ($kcAdmin -and $kcAdminPass) {
        try {
            $resp = Invoke-RestMethod -Method Post -Uri "$kcBase/realms/master/protocol/openid-connect/token" `
                -ContentType 'application/x-www-form-urlencoded' `
                -Body @{
                    grant_type = 'password'
                    client_id  = 'admin-cli'
                    username   = $kcAdmin
                    password   = $kcAdminPass
                }
            if ($resp.access_token) { return $resp.access_token }
        } catch {}
    }
    try {
        $resp = Invoke-RestMethod -Method Post -Uri "$kcBase/realms/$realm/protocol/openid-connect/token" `
            -ContentType 'application/x-www-form-urlencoded' `
            -Body @{
                grant_type    = 'client_credentials'
                client_id     = $clientId
                client_secret = $clientSecret
            }
        return $resp.access_token
    } catch {
        Exit-WithError "Nu pot obtine token de la Keycloak ($kcBase). Este pornit stack-ul? Detalii: $($_.Exception.Message)"
    }
}

function Find-KcUser([string]$Token, [string]$User) {
    $headers = @{ Authorization = "Bearer $Token" }
    $encoded = [System.Uri]::EscapeDataString($User)
    $users = Invoke-RestMethod -Method Get -Uri "$adminBase/users?username=$encoded&exact=true" -Headers $headers
    return ($users | Select-Object -First 1)
}

function Get-KcRole([string]$Token, [string]$RoleName) {
    $headers = @{ Authorization = "Bearer $Token" }
    $roles = Invoke-RestMethod -Method Get -Uri "$adminBase/roles" -Headers $headers
    return ($roles | Where-Object { $_.name -eq $RoleName } | Select-Object -First 1)
}

$token = Get-KcToken
$headers = @{ Authorization = "Bearer $token" }

switch ($Action) {
    'list' {
        Write-Info "Utilizatori in realm '$realm' ($kcBase):"
        $users = Invoke-RestMethod -Method Get -Uri "$adminBase/users?max=500" -Headers $headers
        if (-not $users -or $users.Count -eq 0) {
            Write-Host "  (niciun utilizator)"
            exit 0
        }
        $rows = foreach ($u in $users) {
            try {
                $rm = Invoke-RestMethod -Method Get -Uri "$adminBase/users/$($u.id)/role-mappings/realm" -Headers $headers
                $appRoles = @($rm | Where-Object { $_.name -in @('USER', 'ADMIN') } | ForEach-Object { $_.name })
            } catch {
                $appRoles = @('?')
            }
            [PSCustomObject]@{
                Username = $u.username
                Email    = $u.email
                Enabled  = $u.enabled
                Roles    = if ($appRoles.Count -gt 0) { $appRoles -join ',' } else { '-' }
                Id       = $u.id
            }
        }
        $rows | Format-Table -AutoSize
    }

    'create' {
        if (-not $Username -or -not $Email -or -not $Password) {
            Exit-WithError "Lipsesc parametri. Exemplu: scripts\users.ps1 create -Username ion -Email ion@exemplu.ro -Password 'Parola123!' -Role USER"
        }
        $roleObj = Get-KcRole -Token $token -RoleName $Role
        if (-not $roleObj) { Exit-WithError "Rolul '$Role' nu exista in realm '$realm'." }

        $body = @{
            username      = $Username
            email         = $Email
            firstName     = $Username
            lastName      = 'Martor'
            enabled       = $true
            emailVerified = $true
            credentials   = @(@{ type = 'password'; value = $Password; temporary = $false })
        } | ConvertTo-Json -Depth 4

        try {
            Invoke-RestMethod -Method Post -Uri "$adminBase/users" -Headers $headers -ContentType 'application/json' -Body $body | Out-Null
        } catch {
            Exit-WithError "Crearea userului '$Username' a esuat: $($_.Exception.Message)"
        }

        $created = Find-KcUser -Token $token -User $Username
        if (-not $created) { Exit-WithError "Userul a fost creat dar nu i-am putut citi ID-ul." }

        $rolePayload = ConvertTo-Json -InputObject @(@{ id = $roleObj.id; name = $roleObj.name }) -Depth 3
        Invoke-RestMethod -Method Post -Uri "$adminBase/users/$($created.id)/role-mappings/realm" -Headers $headers -ContentType 'application/json' -Body $rolePayload | Out-Null
        Write-Ok "Utilizator creat: $Username ($Email), rol=$Role, id=$($created.id)"
    }

    'delete' {
        if (-not $Username) { Exit-WithError "Specifica -Username. Exemplu: scripts\users.ps1 delete -Username ion" }
        $u = Find-KcUser -Token $token -User $Username
        if (-not $u) { Exit-WithError "Utilizatorul '$Username' nu exista in realm '$realm'." }

        if (-not $Yes) {
            $ans = Read-Host "Sigur stergi utilizatorul '$Username' (id=$($u.id)) din realm '$realm'? [y/N]"
            if ($ans -notin @('y', 'Y', 'yes')) { Write-Info 'Anulat.'; exit 0 }
        }

        Invoke-RestMethod -Method Delete -Uri "$adminBase/users/$($u.id)" -Headers $headers | Out-Null
        Write-Ok "Utilizator sters: $Username (id=$($u.id))"
    }

    'set-role' {
        if (-not $Username) { Exit-WithError "Specifica -Username si -Role (USER|ADMIN)." }
        $u = Find-KcUser -Token $token -User $Username
        if (-not $u) { Exit-WithError "Utilizatorul '$Username' nu exista." }

        foreach ($oldName in @('USER', 'ADMIN')) {
            $oldObj = Get-KcRole -Token $token -RoleName $oldName
            if ($oldObj) {
                $oldPayload = ConvertTo-Json -InputObject @(@{ id = $oldObj.id; name = $oldObj.name }) -Depth 3
                try {
                    Invoke-RestMethod -Method Delete -Uri "$adminBase/users/$($u.id)/role-mappings/realm" -Headers $headers -ContentType 'application/json' -Body $oldPayload | Out-Null
                } catch {}
            }
        }

        $newObj = Get-KcRole -Token $token -RoleName $Role
        if (-not $newObj) { Exit-WithError "Rolul '$Role' nu exista in realm '$realm'." }
        $newPayload = ConvertTo-Json -InputObject @(@{ id = $newObj.id; name = $newObj.name }) -Depth 3
        Invoke-RestMethod -Method Post -Uri "$adminBase/users/$($u.id)/role-mappings/realm" -Headers $headers -ContentType 'application/json' -Body $newPayload | Out-Null
        Write-Ok "Rol actualizat pentru ${Username}: $Role"
    }

    'reset-password' {
        if (-not $Username -or -not $Password) { Exit-WithError "Specifica -Username si -Password." }
        $u = Find-KcUser -Token $token -User $Username
        if (-not $u) { Exit-WithError "Utilizatorul '$Username' nu exista." }

        $body = @{ type = 'password'; value = $Password; temporary = $false } | ConvertTo-Json
        Invoke-RestMethod -Method Put -Uri "$adminBase/users/$($u.id)/reset-password" -Headers $headers -ContentType 'application/json' -Body $body | Out-Null
        Write-Ok "Parola resetata pentru $Username."
    }
}
