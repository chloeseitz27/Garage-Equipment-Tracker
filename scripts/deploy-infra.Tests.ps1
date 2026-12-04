BeforeAll {
  $deployScript = Join-Path $PSScriptRoot 'deploy-infra.ps1'
  $azState = @{}
  $originalExitCode = $global:LASTEXITCODE
  # A non-GHCR image skips the public-image check; tests opt into it explicitly.
  $common = @{
    Image           = 'example.test/garage:1'
    StaffPassphrase = (ConvertTo-SecureString 'test-passphrase' -AsPlainText -Force)
    SkipGitHubSetup = $true
  }

  # Replace the CLI so these tests never contact Azure or change a subscription.
  function az {
    $azState.Calls.Add(@($args))
    $global:LASTEXITCODE = 0
    $operation = $args[0..1] -join ' '
    if ($operation -eq $azState.FailedOperation) {
      $global:LASTEXITCODE = 1
      return
    }
    switch ($operation) {
      'account set' { return }
      'account show' {
        return '{"id":"sub-id","tenantId":"tenant-id","name":"Test subscription","tenantDefaultDomain":"personal.example","user":{"name":"test"}}'
      }
      'group exists' { return $azState.GroupExists }
      'deployment group' {
        $args[2] | Should -Be 'list'
        return $azState.PreviousAccountName
      }
      'cosmosdb list' {
        return ConvertTo-Json -InputObject $azState.Accounts -Depth 5
      }
      'resource list' { return $azState.AppId }
      'rest --method' {
        $args | Should -Contain "https://management.azure.com$($azState.AppId)/listSecrets?api-version=2024-03-01"
        return ConvertTo-Json -InputObject @{ value = $azState.Secrets } -Depth 5
      }
      'provider show' { return 'Registered' }
      'ad signed-in-user' { return 'test-principal' }
      'deployment sub' {
        $azState.DeploymentArguments = @($args)
        $file = @($args) | Where-Object { "$_".StartsWith('@') } | Select-Object -First 1
        if ($file) { $azState.SecretParameters = (Get-Content -Raw $file.Substring(1) | ConvertFrom-Json).parameters }
        if ($args[2] -eq 'what-if') { return }
        $args[2] | Should -Be 'create'
        return '{"properties":{"outputs":{"appName":{"value":"garage-get-it"},"appUrl":{"value":"https://garage-get-it.example.azurecontainerapps.io"},"deployClientId":{"value":"deploy-client"},"cosmosEndpoint":{"value":"https://test.example"},"cosmosDatabase":{"value":"garage"},"cosmosContainer":{"value":"catalog"},"photoBlobEndpoint":{"value":"https://test.blob.core.windows.net/"},"photoBlobContainer":{"value":"item-photos"}}}}'
      }
      default { throw "Unexpected az call: $args" }
    }
  }

  function gh {
    $azState.GitHubCalls.Add(@($args))
    $global:LASTEXITCODE = 0
  }

  # Stands in for GHCR: the token request succeeds, the manifest exists only if public.
  function Invoke-WebRequest {
    param([string]$Uri, [string]$Method, [switch]$UseBasicParsing, [hashtable]$Headers)
    if ($Uri -like '*/token*') { return [pscustomobject]@{ Content = '{"token":"anonymous"}' } }
    if (-not $azState.ImagePublic) { throw 'manifest unknown' }
  }
}

AfterAll {
  $global:LASTEXITCODE = $originalExitCode
}

Describe 'Photo infrastructure naming' {
  It 'keeps generated Storage account names within Azure naming limits' {
    $mainBicep = Get-Content (Join-Path $PSScriptRoot '..\infra\main.bicep') -Raw
    $match = [regex]::Match($mainBicep, 'accountName:\s*''([a-z0-9]+)\$\{uniqueString')
    $match.Success | Should -BeTrue
    # ARM uniqueString always returns 13 characters.
    $generatedName = $match.Groups[1].Value + ('a' * 13)
    $generatedName.Length | Should -BeGreaterOrEqual 3
    $generatedName.Length | Should -BeLessOrEqual 24
    $generatedName | Should -Match '^[a-z0-9]+$'
  }
}

Describe 'Infrastructure deployment Cosmos location' {
  BeforeEach {
    $azState.Calls = [System.Collections.Generic.List[object]]::new()
    $azState.DeploymentArguments = @()
    $azState.GroupExists = 'true'
    $azState.PreviousAccountName = 'garage-cosmos-test'
    $azState.Accounts = @(@{ name = 'garage-cosmos-test'; location = 'eastus2' })
    $azState.FailedOperation = ''
    $azState.AppId = ''
    $azState.Secrets = @()
    $azState.SecretParameters = $null
    $azState.GitHubCalls = [System.Collections.Generic.List[object]]::new()
    $azState.ImagePublic = $true
  }

  It 'reuses the existing account region without changing the resource group region' {
    & $deployScript @common -SubscriptionId test -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus2'
    $azState.DeploymentArguments | Should -Contain 'location=eastus'
    $azState.DeploymentArguments | Should -Contain 'resourceGroupName=garage-inventory'
  }

  It 'uses the same existing region for what-if' {
    & $deployScript @common -SubscriptionId test -WhatIf

    $azState.DeploymentArguments | Should -Contain 'what-if'
    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus2'
  }

  It 'accepts an explicit matching location and normalizes display names' {
    $azState.Accounts[0].location = 'East US 2'

    & $deployScript @common -SubscriptionId test -CosmosLocation 'EAST US 2' -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus2'
  }

  It 'rejects a conflicting explicit location before registration or deployment' {
    { & $deployScript @common -SubscriptionId test -CosmosLocation eastus -SkipConfirm } |
      Should -Throw '*already exists in*eastus2*'

    $azState.DeploymentArguments.Count | Should -Be 0
    @($azState.Calls | Where-Object { $_[0] -eq 'provider' }).Count | Should -Be 0
  }

  It 'defaults a new resource group to the requested group location' {
    $azState.GroupExists = 'false'

    & $deployScript @common -SubscriptionId test -Location westus2 -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=westus2'
    @($azState.Calls | Where-Object { $_[0] -eq 'cosmosdb' }).Count | Should -Be 0
  }

  It 'honors the explicitly chosen region for a new account' {
    $azState.GroupExists = 'false'

    & $deployScript @common -SubscriptionId test -CosmosLocation eastus2 -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus2'
  }

  It 'does not adopt an unrelated account when there is no deployment history' {
    $azState.PreviousAccountName = ''

    & $deployScript @common -SubscriptionId test -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus'
    @($azState.Calls | Where-Object { $_[0] -eq 'cosmosdb' }).Count | Should -Be 0
  }

  It 'allows a new region if the recorded account no longer exists' {
    $azState.Accounts = @(@{ name = 'garage-cosmos-unrelated'; location = 'westus2' })

    & $deployScript @common -SubscriptionId test -CosmosLocation centralus -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=centralus'
  }

  It 'selects the recorded account rather than another account in the group' {
    $azState.Accounts = @(@{ name = 'garage-cosmos-unrelated'; location = 'westus2' }) + $azState.Accounts

    & $deployScript @common -SubscriptionId test -SkipConfirm

    $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus2'
  }

  It 'fails instead of defaulting the region when discovery fails' -ForEach @(
    @{ Operation = 'group exists'; Reason = 'check resource group' }
    @{ Operation = 'deployment group'; Reason = 'read previous Cosmos deployment' }
    @{ Operation = 'cosmosdb list'; Reason = 'read existing Cosmos accounts' }
  ) {
    $azState.FailedOperation = $Operation

    { & $deployScript @common -SubscriptionId test -SkipConfirm } | Should -Throw "Failed: $Reason"

    $azState.DeploymentArguments.Count | Should -Be 0
  }

  It 'rejects an unrecognized resource group existence response' {
    $azState.GroupExists = ''

    { & $deployScript @common -SubscriptionId test -SkipConfirm } |
      Should -Throw '*Could not determine whether resource group*'

    $azState.DeploymentArguments.Count | Should -Be 0
  }

  It 'rejects an existing account with no location' {
    $azState.Accounts[0].location = ''

    { & $deployScript @common -SubscriptionId test -SkipConfirm } |
      Should -Throw '*Could not read the location*'

    $azState.DeploymentArguments.Count | Should -Be 0
  }
}

Describe 'Hosted app deployment' {
  BeforeEach {
    $azState.Calls = [System.Collections.Generic.List[object]]::new()
    $azState.GitHubCalls = [System.Collections.Generic.List[object]]::new()
    $azState.DeploymentArguments = @()
    $azState.SecretParameters = $null
    $azState.GroupExists = 'true'
    $azState.PreviousAccountName = 'garage-cosmos-test'
    $azState.Accounts = @(@{ name = 'garage-cosmos-test'; location = 'eastus2' })
    $azState.FailedOperation = ''
    $azState.AppId = ''
    $azState.Secrets = @()
    $azState.ImagePublic = $true
  }

  It 'generates a session secret and passes secrets only through a deleted parameters file' {
    & $deployScript @common -SubscriptionId test -SkipConfirm

    $azState.SecretParameters.sessionSecret.value.Length | Should -BeGreaterOrEqual 32
    $azState.SecretParameters.staffPassphrase.value | Should -Be 'test-passphrase'
    $azState.SecretParameters.repairWebhookUrl.value | Should -Be ''
    ($azState.DeploymentArguments -join ' ') | Should -Not -Match 'test-passphrase'
    $azState.DeploymentArguments | Should -Contain 'appLocation=eastus2'
    $azState.DeploymentArguments | Should -Contain 'containerImage=example.test/garage:1'
    $file = $azState.DeploymentArguments | Where-Object { "$_".StartsWith('@') }
    Test-Path $file.Substring(1) | Should -BeFalse
  }

  It 'reuses the existing app''s secrets on redeploy unless new ones are passed' {
    $azState.AppId = '/subscriptions/sub-id/resourceGroups/garage-inventory/providers/Microsoft.App/containerApps/garage-get-it'
    $azState.Secrets = @(
      @{ name = 'session-secret'; value = 'existing-session-secret-that-is-long-enough' }
      @{ name = 'staff-passphrase'; value = 'existing-passphrase' }
      @{ name = 'repair-webhook-url'; value = 'https://teams.example/workflow?sig=1' }
    )
    $redeploy = @{ Image = $common.Image; SkipGitHubSetup = $true }

    & $deployScript @redeploy -SubscriptionId test -SkipConfirm

    $azState.SecretParameters.sessionSecret.value | Should -Be 'existing-session-secret-that-is-long-enough'
    $azState.SecretParameters.staffPassphrase.value | Should -Be 'existing-passphrase'
    $azState.SecretParameters.repairWebhookUrl.value | Should -Be 'https://teams.example/workflow?sig=1'

    & $deployScript @common -SubscriptionId test -SkipConfirm

    $azState.SecretParameters.sessionSecret.value | Should -Be 'existing-session-secret-that-is-long-enough'
    $azState.SecretParameters.staffPassphrase.value | Should -Be 'test-passphrase'
  }

  It 'requires a real passphrase and an HTTPS webhook before deploying' -ForEach @(
    @{ Overrides = @{ StaffPassphrase = $null }; Message = '*passphrase is required*' }
    @{ Overrides = @{ StaffPassphrase = (ConvertTo-SecureString 'short' -AsPlainText -Force) }; Message = '*at least 8 characters*' }
    @{ Overrides = @{ RepairWebhookUrl = (ConvertTo-SecureString 'http://teams.example' -AsPlainText -Force) }; Message = '*must use HTTPS*' }
  ) {
    $arguments = $common.Clone()
    foreach ($key in $Overrides.Keys) { $arguments[$key] = $Overrides[$key] }

    { & $deployScript @arguments -SubscriptionId test -SkipConfirm } | Should -Throw $Message

    $azState.DeploymentArguments.Count | Should -Be 0
  }

  It 'refuses a GHCR image that is not publicly pullable, before deploying' {
    $azState.ImagePublic = $false
    $arguments = $common.Clone()
    $arguments.Image = 'ghcr.io/chloeseitz27/garage-equipment-tracker:latest'

    { & $deployScript @arguments -SubscriptionId test -SkipConfirm } |
      Should -Throw '*isn''t publicly pullable*packages/container/garage-equipment-tracker/settings*'
    $azState.DeploymentArguments.Count | Should -Be 0

    $azState.ImagePublic = $true
    & $deployScript @arguments -SubscriptionId test -SkipConfirm
    $azState.DeploymentArguments | Should -Contain 'containerImage=ghcr.io/chloeseitz27/garage-equipment-tracker:latest'
  }

  It 'sets the GitHub variables the Deploy workflow signs in with' {
    $arguments = $common.Clone()
    $arguments.Remove('SkipGitHubSetup')

    & $deployScript @arguments -SubscriptionId test -SkipConfirm

    $set = @{}
    foreach ($call in $azState.GitHubCalls) {
      $call[0..1] -join ' ' | Should -Be 'variable set'
      $call | Should -Contain 'chloeseitz27/Garage-Equipment-Tracker'
      $set[$call[2]] = $call[4]
    }
    $set.AZURE_CLIENT_ID | Should -Be 'deploy-client'
    $set.AZURE_TENANT_ID | Should -Be 'tenant-id'
    $set.AZURE_SUBSCRIPTION_ID | Should -Be 'sub-id'
    $set.AZURE_RESOURCE_GROUP | Should -Be 'garage-inventory'
    $set.AZURE_CONTAINER_APP | Should -Be 'garage-get-it'
  }
}