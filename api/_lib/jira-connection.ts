import { getIntegrationAccessToken, type StoredIntegration } from './integration-connection.js'
import { refreshJiraToken } from './jira.js'

export function getJiraAccessToken(integration: StoredIntegration) {
  return getIntegrationAccessToken(integration, refreshJiraToken)
}
