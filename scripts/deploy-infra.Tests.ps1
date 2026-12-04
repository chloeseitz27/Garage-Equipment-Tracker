BeforeAll {
  $deployScript = Join-Path $PSScriptRoot 'deploy-infra.ps1'
  $azState = @{}
  $originalExitCode = $global:LASTEXITCODE
  $requiredProviders = @(
    'Microsoft.DocumentDB', 'Microsoft.Storage', 'Microsoft.Web', 'Microsoft.Insights',
    'Microsoft.App', 'Microsoft.OperationalInsights', 'Microsoft.ManagedIdentity'
  )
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
      'provider list' {
        $azState.ProviderListCount++
        if ($azState.ProviderResponses.Count -gt 0) {
          $index = [Math]::Min($azState.ProviderListCount - 1, $azState.ProviderResponses.Count - 1)
          return ConvertTo-Json -InputObject $azState.ProviderResponses[$index] -Depth 5
        }
        return ConvertTo-Json -InputObject @($requiredProviders | ForEach-Object {
          @{ namespace = $_; registrationState = 'Registered' }
        })
      }
      'provider register' { return }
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
    if ($args[2] -in $azState.FailedGitHubVariables) { $global:LASTEXITCODE = 1 }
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
    $azState.ProviderListCount = 0
    $azState.ProviderResponses = @()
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

  It 'names each deployment with a distinct UTC timestamp without changing resource parameters' {
    $names = @(foreach ($run in 1..2) {
      $output = & $deployScript @common -SubscriptionId test -SkipConfirm 6>&1 | Out-String

      $nameIndex = [array]::IndexOf($azState.DeploymentArguments, '--name')
      $nameIndex | Should -BeGreaterOrEqual 0
      $name = $azState.DeploymentArguments[$nameIndex + 1]
      $name | Should -Match '^garage-infra-\d{8}T\d{13}Z$'
      $output | Should -Match ([regex]::Escape("Deployment: $name"))
      $azState.DeploymentArguments | Should -Contain 'resourceGroupName=garage-inventory'
      $azState.DeploymentArguments | Should -Contain 'cosmosLocation=eastus2'
      $name
    })

    $names[0] | Should -Not -Be $names[1]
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

  It 'checks already registered providers in one batch without registration or waiting' {
    Mock Start-Sleep {}

    & $deployScript @common -SubscriptionId test -SkipConfirm

    $azState.ProviderListCount | Should -Be 1
    @($azState.Calls | Where-Object { $_[0..1] -join ' ' -eq 'provider register' }).Count | Should -Be 0
    Should -Invoke Start-Sleep -Times 0 -Exactly
  }

  It 'starts all needed registrations before polling and waits for every provider' {
    Mock Start-Sleep {}
    $initial = @($requiredProviders | ForEach-Object {
      @{ namespace = $_; registrationState = 'NotRegistered' }
    })
    $initial[0].registrationState = 'Registering'
    $partial = @($requiredProviders | ForEach-Object {
      @{ namespace = $_; registrationState = 'Registered' }
    })
    $partial[0].registrationState = 'Registering'
    $finished = @($requiredProviders | ForEach-Object {
      @{ namespace = $_; registrationState = 'Registered' }
    })
    $azState.ProviderResponses = @($initial, $partial, $finished)

    & $deployScript @common -SubscriptionId test -SkipConfirm

    $calls = @($azState.Calls | Where-Object { $_[0] -eq 'provider' })
    $calls.Count | Should -Be 9
    $calls[0][1] | Should -Be 'list'
    foreach ($index in 1..6) {
      $calls[$index][1] | Should -Be 'register'
      $calls[$index] | Should -Contain $requiredProviders[$index]
      $calls[$index] | Should -Not -Contain '--wait'
    }
    $calls[7][1] | Should -Be 'list'
    $calls[8][1] | Should -Be 'list'
    Should -Invoke Start-Sleep -Times 2 -Exactly
    $azState.DeploymentArguments | Should -Contain 'create'
  }

  It 'stops before deployment if provider <Operation> fails' -ForEach @(
    @{ Operation = 'list' }
    @{ Operation = 'register' }
  ) {
    $azState.ProviderResponses = @(,@($requiredProviders | ForEach-Object {
      @{ namespace = $_; registrationState = 'NotRegistered' }
    }))
    $azState.FailedOperation = "provider $Operation"

    { & $deployScript @common -SubscriptionId test -SkipConfirm } | Should -Throw 'Failed:*'

    $azState.DeploymentArguments.Count | Should -Be 0
  }

  It 'rejects a missing provider state instead of proceeding with deployment' {
    $azState.ProviderResponses = @(,@())

    { & $deployScript @common -SubscriptionId test -SkipConfirm } |
      Should -Throw '*Could not read registration state for Microsoft.DocumentDB*'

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
    $azState.FailedGitHubVariables = @()
    $azState.ProviderListCount = 0
    $azState.ProviderResponses = @()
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

  It 'prints all repository variables without calling GitHub when setup is skipped' {
    $output = (& $deployScript @common -SubscriptionId test -ResourceGroup custom-group -SkipConfirm 6>&1 | Out-String)

    $azState.GitHubCalls.Count | Should -Be 0
    $output | Should -Match 'Settings > Secrets and variables > Actions > Variables'
    $output | Should -Match 'AZURE_CLIENT_ID=deploy-client'
    $output | Should -Match 'AZURE_TENANT_ID=tenant-id'
    $output | Should -Match 'AZURE_SUBSCRIPTION_ID=sub-id'
    $output | Should -Match 'AZURE_RESOURCE_GROUP=custom-group'
    $output | Should -Match 'AZURE_CONTAINER_APP=garage-get-it'
  }

  It 'continues with all variables and manual instructions when <Failure> fails' -ForEach @(
    @{ Failure = 'the first variable'; FailedNames = @('AZURE_CLIENT_ID') }
    @{ Failure = 'every variable'; FailedNames = @('AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'AZURE_SUBSCRIPTION_ID', 'AZURE_RESOURCE_GROUP', 'AZURE_CONTAINER_APP') }
  ) {
    $arguments = $common.Clone()
    $arguments.Remove('SkipGitHubSetup')
    $azState.FailedGitHubVariables = $FailedNames

    $text = & $deployScript @arguments -SubscriptionId test -SkipConfirm 3>&1 6>&1 | Out-String

    $text | Should -Match 'AZURE_CLIENT_ID=deploy-client'
    $text | Should -Match 'AZURE_TENANT_ID=tenant-id'
    $text | Should -Match 'AZURE_SUBSCRIPTION_ID=sub-id'
    $text | Should -Match 'AZURE_RESOURCE_GROUP=garage-inventory'
    $text | Should -Match 'AZURE_CONTAINER_APP=garage-get-it'
    $azState.GitHubCalls.Count | Should -Be 5
    $text | Should -Match ([regex]::Escape("Set these repository variables by hand using the values printed above: $($FailedNames -join ', ')."))
    $text | Should -Match 'For local development against the same data'
    $text | Should -Match 'PHOTO_BLOB_CONTAINER=item-photos'
    $text | Should -Not -Match 'Merges to main now deploy automatically'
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