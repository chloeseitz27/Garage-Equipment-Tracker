/*
  Identities for the hosted app.

  - garage-app-identity: what the running container signs in as. Granted Cosmos
    data access and blob access to the photo container, so the app needs no keys.
  - garage-deploy-identity: what GitHub Actions signs in as to roll out a new
    image. It trusts only tokens GitHub issues to this repository's deployment
    environment (no stored password), and is granted Contributor on the container
    app alone (see app.bicep).
*/

param location string

@description('GitHub repository allowed to deploy, as owner/name.')
param githubRepository string

@description('GitHub Actions environment whose jobs may deploy.')
param githubEnvironment string = 'production'

resource appIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'garage-app-identity'
  location: location
}

resource deployIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'garage-deploy-identity'
  location: location
}

resource githubFederation 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: deployIdentity
  name: 'github-${githubEnvironment}'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubRepository}:environment:${githubEnvironment}'
    audiences: ['api://AzureADTokenExchange']
  }
}

output appIdentityId string = appIdentity.id
output appPrincipalId string = appIdentity.properties.principalId
output appClientId string = appIdentity.properties.clientId
output deployPrincipalId string = deployIdentity.properties.principalId
output deployClientId string = deployIdentity.properties.clientId
