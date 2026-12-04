/*
  Garage Inventory infrastructure: Cosmos, photo storage, and the hosted app on
  Azure Container Apps with its managed identities.

  Subscription-scoped so it owns the resource group too, making the whole
  deployment reproducible from nothing. Deploy with scripts/deploy-infra.ps1,
  which supplies the secrets (generating the session secret and reusing
  existing ones on redeploys).

  Idempotent — re-running reconciles rather than duplicating.
*/
targetScope = 'subscription'

@description('Azure region for the resource group.')
param location string = 'eastus'

@description('''
Region for Cosmos. Kept separate from the group's location because Cosmos
capacity varies by region — popular regions return ServiceUnavailable for new
accounts, and a group's location cannot be changed after creation.
''')
param cosmosLocation string = location

@description('Resource group to create or reuse.')
param resourceGroupName string = 'garage-inventory'

@description('''
Object id granted Cosmos data-plane access — normally your own user.
Get it with: az ad signed-in-user show --query id -o tsv
''')
param principalId string = ''

@description('Set false if the subscription has already used its one free-tier Cosmos account.')
param enableFreeTier bool = true

@description('Region for the hosted app, its identities, and its logs.')
param appLocation string = 'eastus2'

@description('Public container image for the app. GitHub Actions rolls out new tags after this.')
param containerImage string = 'ghcr.io/chloeseitz27/garage-equipment-tracker:latest'

@description('GitHub repository (owner/name) whose production environment may deploy the app.')
param githubRepository string = 'chloeseitz27/Garage-Equipment-Tracker'

@description('Signs staff session cookies. The deploy script generates it once and then reuses it.')
@secure()
param sessionSecret string

@description('Shared staff passphrase. Defaults never reach Azure: the deploy script requires one.')
@secure()
param staffPassphrase string

@description('Teams Workflows webhook URL for repair and maintenance posts. Empty logs them instead.')
@secure()
param repairWebhookUrl string = ''

/*
  Cosmos account names are globally unique. Deriving from the subscription and
  group keeps redeploys stable — a random suffix would orphan the old account
  and burn the one free-tier slot.
*/
var cosmosAccountName = 'garage-cosmos-${uniqueString(subscription().subscriptionId, resourceGroupName)}'

resource rg 'Microsoft.Resources/resourceGroups@2021-04-01' = {
  name: resourceGroupName
  location: location
}

module identities 'modules/identities.bicep' = {
  name: 'identities'
  scope: rg
  params: {
    location: appLocation
    githubRepository: githubRepository
  }
}

module cosmos 'modules/cosmos.bicep' = {
  name: 'cosmos'
  scope: rg
  params: {
    location: cosmosLocation
    accountName: cosmosAccountName
    principalId: principalId
    appPrincipalId: identities.outputs.appPrincipalId
    enableFreeTier: enableFreeTier
  }
}

module photos 'modules/photos.bicep' = {
  name: 'photos'
  scope: rg
  params: {
    location: location
    accountName: 'garagephoto${uniqueString(subscription().subscriptionId, resourceGroupName)}'
    principalId: principalId
    appPrincipalId: identities.outputs.appPrincipalId
  }
}

module app 'modules/app.bicep' = {
  name: 'app'
  scope: rg
  params: {
    location: appLocation
    image: containerImage
    appIdentityId: identities.outputs.appIdentityId
    appClientId: identities.outputs.appClientId
    deployPrincipalId: identities.outputs.deployPrincipalId
    cosmosEndpoint: cosmos.outputs.endpoint
    cosmosDatabase: cosmos.outputs.databaseName
    cosmosContainer: cosmos.outputs.containerName
    photoBlobEndpoint: photos.outputs.endpoint
    photoBlobContainer: photos.outputs.containerName
    sessionSecret: sessionSecret
    staffPassphrase: staffPassphrase
    repairWebhookUrl: repairWebhookUrl
  }
}

output resourceGroupName string = rg.name
output appName string = app.outputs.name
output appUrl string = app.outputs.url
output deployClientId string = identities.outputs.deployClientId
output photoBlobEndpoint string = photos.outputs.endpoint
output photoBlobContainer string = photos.outputs.containerName
output cosmosAccountName string = cosmos.outputs.accountName
output cosmosLocation string = cosmosLocation
output cosmosEndpoint string = cosmos.outputs.endpoint
output cosmosDatabase string = cosmos.outputs.databaseName
output cosmosContainer string = cosmos.outputs.containerName
