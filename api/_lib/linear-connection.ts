import { getIntegrationAccessToken, type StoredIntegration } from './integration-connection.js'
import { refreshLinearToken } from './linear.js'

export function getLinearAccessToken(integration: StoredIntegration) {
  return getIntegrationAccessToken(integration, refreshLinearToken)
}
