/*
  The hosted app: one container serving the API and the built web app from the
  same origin, on Azure Container Apps.

  Exactly one replica, always on: the API runs the hourly maintenance check
  in-process, and its rate limits are in memory. A second replica would
  duplicate both.
*/

param location string
param appName string = 'garage-get-it'

@description('Container image, e.g. ghcr.io/owner/garage-equipment-tracker:<sha>. Must be publicly pullable.')
param image string

param appIdentityId string
param appClientId string
param deployPrincipalId string

param cosmosEndpoint string
param cosmosDatabase string
param cosmosContainer string
param photoBlobEndpoint string
param photoBlobContainer string

@secure()
@minLength(32)
param sessionSecret string

@secure()
@minLength(8)
param staffPassphrase string

@description('Teams Workflows webhook URL for repair and maintenance posts. Empty logs them instead.')
@secure()
param repairWebhookUrl string = ''

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'garage-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'garage-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

// The default address; a custom domain can replace it later.
var publicUrl = 'https://${appName}.${environment.properties.defaultDomain}'
var notify = !empty(repairWebhookUrl)

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: appName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${appIdentityId}': {} }
  }
  properties: {
    managedEnvironmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3001
        transport: 'auto'
        allowInsecure: false
      }
      secrets: concat([
        { name: 'session-secret', value: sessionSecret }
        { name: 'staff-passphrase', value: staffPassphrase }
      ], notify ? [{ name: 'repair-webhook-url', value: repairWebhookUrl }] : [])
    }
    template: {
      containers: [
        {
          name: 'app'
          image: image
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: concat([
            { name: 'NODE_ENV', value: 'production' }
            { name: 'PORT', value: '3001' }
            // Ingress terminates HTTPS and adds X-Forwarded-For.
            { name: 'TRUST_PROXY', value: '1' }
            { name: 'SECURE_COOKIES', value: 'true' }
            { name: 'PUBLIC_APP_URL', value: publicUrl }
            { name: 'STORAGE', value: 'cosmos' }
            { name: 'COSMOS_ENDPOINT', value: cosmosEndpoint }
            { name: 'COSMOS_DATABASE', value: cosmosDatabase }
            { name: 'COSMOS_CONTAINER', value: cosmosContainer }
            { name: 'PHOTO_STORAGE', value: 'azure' }
            { name: 'PHOTO_BLOB_ENDPOINT', value: photoBlobEndpoint }
            { name: 'PHOTO_BLOB_CONTAINER', value: photoBlobContainer }
            // Selects the user-assigned identity for DefaultAzureCredential.
            { name: 'AZURE_CLIENT_ID', value: appClientId }
            { name: 'SESSION_SECRET', secretRef: 'session-secret' }
            { name: 'STAFF_PASSPHRASE', secretRef: 'staff-passphrase' }
            { name: 'REPAIR_NOTIFIER', value: notify ? 'webhook' : 'log' }
          ], notify ? [{ name: 'REPAIR_WEBHOOK_URL', secretRef: 'repair-webhook-url' }] : [])
          probes: [
            {
              type: 'Startup'
              httpGet: { path: '/api/health', port: 3001 }
              periodSeconds: 5
              failureThreshold: 24
            }
            {
              type: 'Liveness'
              httpGet: { path: '/api/health', port: 3001 }
              periodSeconds: 30
            }
            {
              type: 'Readiness'
              httpGet: { path: '/api/health', port: 3001 }
              periodSeconds: 10
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 1
      }
    }
  }
}

// Lets the GitHub deploy identity roll out new images to this app and nothing else.
var contributorRoleId = 'b24988ac-6180-42a0-ab88-20f7382dd24c'
resource deployAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(app.id, deployPrincipalId, contributorRoleId)
  scope: app
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributorRoleId)
    principalId: deployPrincipalId
    principalType: 'ServicePrincipal'
  }
}

output name string = app.name
output url string = publicUrl
