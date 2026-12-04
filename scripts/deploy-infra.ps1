<#
.SYNOPSIS
  Deploys Garage Inventory infrastructure and the hosted app from infra/main.bicep.

.DESCRIPTION
  Checks required resource providers in a batch and registers them concurrently,
  then runs an idempotent
  subscription-scoped Bicep deployment: Cosmos, photo storage, and the app on
  Azure Container Apps with its managed identities. Safe to re-run: the Cosmos
  account recorded by a previous deployment keeps its existing location, and
  the app's existing secrets are reused unless new ones are passed.

  Secrets: the session secret is generated on first deploy; a staff passphrase
  is required (prompted for when not passed). Both are stored only as Container
  Apps secrets, and are handed to the deployment in a temporary parameters file
  rather than on the command line.

  Afterwards, the script prints the GitHub repository variables the Deploy
  workflow uses to roll out each merge to main, then sets them with gh.
  Pass -SkipGitHubSetup to copy the values into GitHub by hand instead;
  no GitHub CLI or GitHub sign-in is needed on the Azure deployment machine.

  Note on error handling: PowerShell's $ErrorActionPreference does NOT apply to
  native commands like `az`. A failing az call sets $LASTEXITCODE but does not
  throw, so every invocation is checked explicitly. An earlier version of this
  script omitted that and cheerfully reported success after four failures.

.EXAMPLE
  .\scripts\deploy-infra.ps1 -SubscriptionId 368aada2-229f-4299-ac6f-a8e15a4d2589

.EXAMPLE
  .\scripts\deploy-infra.ps1 -SubscriptionId <guid> -WhatIf

.EXAMPLE
  .\scripts\deploy-infra.ps1 -SubscriptionId <guid> -CosmosLocation eastus2

.EXAMPLE
  # Deploy with your Azure account, then enter the printed variables in GitHub.
  .\scripts\deploy-infra.ps1 -SubscriptionId <guid> -SkipGitHubSetup

.EXAMPLE
  # Change the passphrase or connect Teams on an existing deployment.
  .\scripts\deploy-infra.ps1 -SubscriptionId <guid> -StaffPassphrase (Read-Host -AsSecureString) -RepairWebhookUrl (Read-Host -AsSecureString)
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$SubscriptionId,
  [string]$Location = 'eastus',
  [string]$CosmosLocation = '',
  [string]$AppLocation = 'eastus2',
  [string]$ResourceGroup = 'garage-inventory',
  [string]$Image = 'ghcr.io/chloeseitz27/garage-equipment-tracker:latest',
  [string]$GitHubRepository = 'chloeseitz27/Garage-Equipment-Tracker',
  [SecureString]$StaffPassphrase,
  [SecureString]$RepairWebhookUrl,
  [switch]$SkipGitHubSetup,
  [switch]$WhatIf,
  [switch]$SkipConfirm
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$template = Join-Path $repoRoot 'infra\main.bicep'
$appName = 'garage-get-it'

function ConvertFrom-SecureValue([SecureString]$Value) {
  if (-not $Value) { return '' }
  return [System.Net.NetworkCredential]::new('', $Value).Password
}

<#
  Container Apps pulls the image anonymously, so a private GHCR package fails
  only after a long, opaque revision timeout. Check up front instead. Only
  ghcr.io images are checked.
#>
function Test-PublicGhcrImage([string]$Reference) {
  $match = [regex]::Match($Reference, '^ghcr\.io/(?<path>[^:@]+)(?::(?<tag>[^@]+))?$')
  if (-not $match.Success) { return $true }
  $path = $match.Groups['path'].Value
  $tag = if ($match.Groups['tag'].Success) { $match.Groups['tag'].Value } else { 'latest' }
  try {
    $token = (Invoke-WebRequest -Uri "https://ghcr.io/token?scope=repository:${path}:pull" -UseBasicParsing |
      Select-Object -ExpandProperty Content | ConvertFrom-Json).token
    Invoke-WebRequest -Method Head -Uri "https://ghcr.io/v2/$path/manifests/$tag" -UseBasicParsing -Headers @{
      Authorization = "Bearer $token"
      Accept        = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'
    } | Out-Null
    return $true
  }
  catch {
    return $false
  }
}

function Invoke-Az {
  param([string[]]$Arguments, [string]$Because)

  # stderr is captured to a file rather than merged with 2>&1. az writes
  # warnings (upgrade notices and similar) to stderr, and merging them into
  # stdout corrupts any JSON the caller is about to parse.
  $errFile = [System.IO.Path]::GetTempFileName()
  try {
    $output = & az @Arguments 2>$errFile
    if ($LASTEXITCODE -ne 0) {
      Get-Content $errFile -ErrorAction SilentlyContinue | ForEach-Object {
        Write-Host $_ -ForegroundColor DarkYellow
      }
      $output | ForEach-Object { Write-Host $_ -ForegroundColor DarkYellow }
      throw "Failed: $Because"
    }
    return $output
  }
  finally {
    Remove-Item $errFile -ErrorAction SilentlyContinue
  }
}

Invoke-Az @('account', 'set', '--subscription', $SubscriptionId) 'select subscription'
$account = (Invoke-Az @('account', 'show', '-o', 'json') 'read subscription') | ConvertFrom-Json

Write-Host "Subscription : $($account.name)"
Write-Host "Tenant       : $($account.tenantDefaultDomain)"
Write-Host "Signed in as : $($account.user.name)"
Write-Host ''

# This repo's CLI defaults to a Microsoft corporate subscription. Refuse to
# deploy a personal project there by accident.
if ($account.tenantDefaultDomain -eq 'microsoft.onmicrosoft.com') {
  throw "Refusing to deploy into the Microsoft corporate tenant. Run 'az login --tenant <your-tenant>' first."
}

# The module deployment records the exact deterministic account name, even
# when deployment failed after creating the account. Do not guess from a prefix
# or adopt another account that happens to be in the same resource group.
$groupExists = ((Invoke-Az @('group', 'exists', '--name', $ResourceGroup, '-o', 'json') 'check resource group') | Out-String).Trim()
if ($groupExists -notin @('true', 'false')) {
  throw "Could not determine whether resource group '$ResourceGroup' exists."
}
if ($groupExists -eq 'true') {
  $accountName = ((Invoke-Az @(
    'deployment', 'group', 'list', '--resource-group', $ResourceGroup,
    '--query', "[?name=='cosmos'].properties.parameters.accountName.value | [0]", '-o', 'tsv'
  ) 'read previous Cosmos deployment') | Out-String).Trim()

  if ($accountName) {
    $accounts = (Invoke-Az @(
      'cosmosdb', 'list', '--resource-group', $ResourceGroup,
      '--query', '[].{name:name,location:location}', '-o', 'json'
    ) 'read existing Cosmos accounts') | ConvertFrom-Json
    $existingAccount = $accounts | Where-Object { $_.name -eq $accountName }
    if ($existingAccount) {
      $existingLocation = $existingAccount.location
      if ([string]::IsNullOrWhiteSpace($existingLocation)) {
        throw "Could not read the location of existing Cosmos account '$accountName'."
      }
      # ARM can return display names (East US 2) rather than CLI names (eastus2).
      $existingLocation = $existingLocation.ToLowerInvariant() -replace '\s', ''
      if ($CosmosLocation -and ($CosmosLocation -replace '\s', '') -ne $existingLocation) {
        throw "Cosmos account '$accountName' already exists in '$existingLocation', not '$CosmosLocation'. Re-run without -CosmosLocation or use -CosmosLocation $existingLocation. This script cannot move an existing account."
      }
      $CosmosLocation = $existingLocation
      Write-Host "Reusing Cosmos account '$accountName' in $CosmosLocation."
    }
  }
}
if (-not $CosmosLocation) { $CosmosLocation = $Location }

# Container Apps pulls anonymously, so the image must be public before deploying.
if (-not (Test-PublicGhcrImage $Image)) {
  $package = ($Image -replace '^ghcr\.io/', '' -replace '[:@].*$', '')
  $owner, $name = $package.Split('/', 2)
  $message = "Container image '$Image' isn't publicly pullable yet. Merge to main (or run 'gh workflow run deploy.yml') to build it, then make the package public at https://github.com/users/$owner/packages/container/$name/settings."
  if ($WhatIf) { Write-Warning $message } else { throw $message }
}

# Reuse the app's secrets on redeploys, so staff aren't signed out and the
# passphrase and webhook don't have to be re-entered.
$existingSecrets = @{}
if ($groupExists -eq 'true') {
  $appId = ((Invoke-Az @(
    'resource', 'list', '--resource-group', $ResourceGroup, '--resource-type', 'Microsoft.App/containerApps',
    '--query', "[?name=='$appName'].id | [0]", '-o', 'tsv'
  ) 'look for the existing app') | Out-String).Trim()
  if ($appId) {
    $listed = (Invoke-Az @(
      'rest', '--method', 'post', '--url', "https://management.azure.com$appId/listSecrets?api-version=2024-03-01", '-o', 'json'
    ) 'read existing app secrets') | ConvertFrom-Json
    foreach ($secret in $listed.value) { $existingSecrets[$secret.name] = $secret.value }
  }
}

$sessionSecret = $existingSecrets['session-secret']
if (-not $sessionSecret) {
  $bytes = [byte[]]::new(48)
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $sessionSecret = [Convert]::ToBase64String($bytes)
}

$passphrase = ConvertFrom-SecureValue $StaffPassphrase
if (-not $passphrase) { $passphrase = $existingSecrets['staff-passphrase'] }
if (-not $passphrase) {
  if ($WhatIf) {
    $passphrase = 'what-if-placeholder'
  }
  elseif ($SkipConfirm) {
    throw 'A staff passphrase is required for the first deployment. Pass -StaffPassphrase.'
  }
  else {
    $first = ConvertFrom-SecureValue (Read-Host 'Staff passphrase (8+ characters)' -AsSecureString)
    $second = ConvertFrom-SecureValue (Read-Host 'Confirm staff passphrase' -AsSecureString)
    if ($first -cne $second) { throw 'The passphrases did not match.' }
    $passphrase = $first
  }
}
if ($passphrase.Length -lt 8) { throw 'The staff passphrase must be at least 8 characters.' }

$webhook = ConvertFrom-SecureValue $RepairWebhookUrl
if (-not $webhook) { $webhook = $existingSecrets['repair-webhook-url'] }
if (-not $webhook) { $webhook = '' }
if ($webhook -and -not $webhook.StartsWith('https://')) { throw 'The repair webhook URL must use HTTPS.' }

if (-not $WhatIf -and -not $SkipConfirm) {
  if ((Read-Host 'Deploy here? (y/N)') -ne 'y') { Write-Host 'Aborted.'; exit 1 }
}

# A new subscription has almost no providers registered; Cosmos fails with
# MissingSubscriptionRegistration without this. Registration is idempotent.
Write-Host 'Ensuring resource providers are registered...'
$requiredProviders = @(
  'Microsoft.DocumentDB', 'Microsoft.Storage', 'Microsoft.Web', 'Microsoft.Insights',
  'Microsoft.App', 'Microsoft.OperationalInsights', 'Microsoft.ManagedIdentity'
)
$providerQuery = '[].{namespace:namespace,registrationState:registrationState}'
$providers = (Invoke-Az @('provider', 'list', '--query', $providerQuery, '-o', 'json') 'read resource provider states') | ConvertFrom-Json
$pendingProviders = @()
foreach ($ns in $requiredProviders) {
  $provider = $providers | Where-Object { $_.namespace -eq $ns }
  if (-not $provider -or [string]::IsNullOrWhiteSpace($provider.registrationState)) {
    throw "Could not read registration state for $ns."
  }
  if ($provider.registrationState -eq 'Registered') {
    Write-Host "  $ns ok"
    continue
  }
  $pendingProviders += $ns
  if ($provider.registrationState -ne 'Registering') {
    Write-Host "  registering $ns..."
    # Without --wait, Azure registers providers concurrently.
    Invoke-Az @('provider', 'register', '--namespace', $ns, '-o', 'none') "register $ns" | Out-Null
  }
}
$registrationDeadline = [DateTime]::UtcNow.AddMinutes(10)
while ($pendingProviders.Count -gt 0) {
  if ([DateTime]::UtcNow -ge $registrationDeadline) {
    throw "Timed out waiting for resource provider registration: $($pendingProviders -join ', ')."
  }
  Write-Host "  Waiting for registration: $($pendingProviders -join ', ')..."
  Start-Sleep -Seconds 5
  $providers = (Invoke-Az @('provider', 'list', '--query', $providerQuery, '-o', 'json') 'read resource provider states') | ConvertFrom-Json
  $pendingProviders = @(
    foreach ($ns in $pendingProviders) {
      $provider = $providers | Where-Object { $_.namespace -eq $ns }
      if (-not $provider -or [string]::IsNullOrWhiteSpace($provider.registrationState)) {
        throw "Could not read registration state for $ns."
      }
      if ($provider.registrationState -eq 'Registered') { Write-Host "  $ns ok" }
      else { $ns }
    }
  )
}

$principalId = ((Invoke-Az @('ad', 'signed-in-user', 'show', '--query', 'id', '-o', 'tsv') 'read signed-in user') | Out-String).Trim()

$parameters = @(
  "resourceGroupName=$ResourceGroup",
  "location=$Location",
  "cosmosLocation=$CosmosLocation",
  "appLocation=$AppLocation",
  "principalId=$principalId",
  "containerImage=$Image",
  "githubRepository=$GitHubRepository"
)

# Secrets go in a temporary parameters file in the user's temp folder, deleted
# right after, never on the command line where other processes could see them.
$secretFile = Join-Path ([System.IO.Path]::GetTempPath()) "garage-deploy-$([guid]::NewGuid()).json"
@{
  '$schema'      = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'
  contentVersion = '1.0.0.0'
  parameters     = @{
    sessionSecret    = @{ value = $sessionSecret }
    staffPassphrase  = @{ value = $passphrase }
    repairWebhookUrl = @{ value = $webhook }
  }
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $secretFile -Encoding utf8
$parameters += "@$secretFile"

try {
  if ($WhatIf) {
    Write-Host "`nRunning what-if (no changes will be made)..."
    & az deployment sub what-if --location $Location --template-file $template --parameters @parameters
    if ($LASTEXITCODE -ne 0) { throw 'what-if failed' }
    exit 0
  }

  Write-Host "`nDeploying Cosmos to $CosmosLocation, photo storage to $Location, and the app to $AppLocation (first deployment takes several minutes)..."
  $deploymentName = "garage-infra-$([DateTime]::UtcNow.ToString("yyyyMMdd'T'HHmmssfffffff'Z'", [Globalization.CultureInfo]::InvariantCulture))"
  Write-Host "Deployment: $deploymentName"
  $deployArgs = @('deployment', 'sub', 'create', '--name', $deploymentName, '--location', $Location, '--template-file', $template, '--parameters') + $parameters + @('-o', 'json')
  $result = (Invoke-Az $deployArgs 'deploy infrastructure') | ConvertFrom-Json
}
finally {
  Remove-Item -LiteralPath $secretFile -ErrorAction SilentlyContinue
}
$out = $result.properties.outputs

Write-Host "`nDeployed.`n" -ForegroundColor Green
Write-Host "App: $($out.appUrl.value)"
Write-Host "Repair and maintenance posts: $(if ($webhook) { 'Teams webhook' } else { 'logged only (pass -RepairWebhookUrl to connect Teams)' })"
Write-Host ''

# The Deploy workflow signs in as the deploy identity through GitHub's OIDC
# token, so these are identifiers, not secrets.
$variables = [ordered]@{
  AZURE_CLIENT_ID       = $out.deployClientId.value
  AZURE_TENANT_ID       = $account.tenantId
  AZURE_SUBSCRIPTION_ID = $account.id
  AZURE_RESOURCE_GROUP  = $ResourceGroup
  AZURE_CONTAINER_APP   = $out.appName.value
}
Write-Host "GitHub Actions repository variables for $GitHubRepository (Settings > Secrets and variables > Actions > Variables):"
foreach ($name in $variables.Keys) { Write-Host "  $name=$($variables[$name])" }
if ($SkipGitHubSetup -or -not (Get-Command gh -ErrorAction SilentlyContinue)) {
  Write-Host 'Set these variables by hand in GitHub so merges to main deploy. No GitHub CLI sign-in is required here.'
}
else {
  Write-Host "Setting GitHub Actions variables on $GitHubRepository..."
  $failedVariables = @()
  foreach ($name in $variables.Keys) {
    & gh variable set $name --body "$($variables[$name])" --repo $GitHubRepository | Out-Null
    if ($LASTEXITCODE -ne 0) {
      $failedVariables += $name
      Write-Warning "Failed to set GitHub variable $name."
    }
  }
  if ($failedVariables.Count -gt 0) {
    Write-Warning "Infrastructure is deployed, but GitHub setup is incomplete. Set these repository variables by hand using the values printed above: $($failedVariables -join ', '). Use -SkipGitHubSetup on future deployments to skip GitHub CLI setup."
  }
  else {
    Write-Host '  Merges to main now deploy automatically.'
  }
}

Write-Host ''
Write-Host 'For local development against the same data, add to .env:'
Write-Host '  STORAGE=cosmos'
Write-Host "  COSMOS_ENDPOINT=$($out.cosmosEndpoint.value)"
Write-Host "  COSMOS_DATABASE=$($out.cosmosDatabase.value)"
Write-Host "  COSMOS_CONTAINER=$($out.cosmosContainer.value)"
Write-Host '  PHOTO_STORAGE=azure'
Write-Host "  PHOTO_BLOB_ENDPOINT=$($out.photoBlobEndpoint.value)"
Write-Host "  PHOTO_BLOB_CONTAINER=$($out.photoBlobContainer.value)"
Write-Host '  MAINTENANCE_CHECKS=off   # the hosted app runs them; a local run would swallow Teams posts'
