import { getProjectIntegration, updateProjectIntegrationTokens } from './store.js'
import { decryptToken, encryptToken } from './tokens.js'

export type StoredIntegration = NonNullable<Awaited<ReturnType<typeof getProjectIntegration>>>

type RefreshedTokens = {
  accessToken: string
  refreshToken: string | null
  expiresAt: string | null
  grantedScopes?: string | null
}

function isUsable({ tokenExpiresAt }: StoredIntegration) {
  return !tokenExpiresAt || Date.parse(tokenExpiresAt) > Date.now() + 60_000
}

/** Identifies a connection and its destination. Clients send it back to prove which one the person saw. */
export function connectionKey({ id, workspaceId, containerId }: StoredIntegration) {
  return JSON.stringify([id, workspaceId, containerId])
}

/** True while the project still sends to the connection and destination that `expected` was read from. */
export function sameConnection(expected: StoredIntegration, current: StoredIntegration | null): current is StoredIntegration {
  return current !== null && connectionKey(current) === connectionKey(expected)
}

/** Returns a token for exactly the connection it was given, or throws `integration_changed`. */
export async function getIntegrationAccessToken(
  integration: StoredIntegration,
  refresh: (refreshToken: string) => Promise<RefreshedTokens>,
) {
  if (isUsable(integration)) return decryptToken(integration.accessTokenCiphertext)
  if (!integration.refreshTokenCiphertext) throw new Error(`${integration.provider}_reauthorization_required`)

  let refusal: unknown
  const tokens = await refresh(decryptToken(integration.refreshTokenCiphertext)).catch((error: unknown) => {
    refusal = error
    return null
  })
  const saved = tokens && await updateProjectIntegrationTokens({
    id: integration.id,
    // Always set here: a token without an expiry is never refreshed.
    replacesExpiry: integration.tokenExpiresAt!,
    accessTokenCiphertext: encryptToken(tokens.accessToken),
    refreshTokenCiphertext: tokens.refreshToken ? encryptToken(tokens.refreshToken) : integration.refreshTokenCiphertext,
    tokenExpiresAt: tokens.expiresAt,
    grantedScopes: tokens.grantedScopes ?? integration.grantedScopes,
  }).catch((error: unknown) => {
    // The provider accepts the stored refresh token again only for a few minutes, so this must be visible.
    console.error(`New ${integration.provider} tokens could not be saved`)
    throw error
  })

  // Refused or not saved: another request may have refreshed first, so use what it stored.
  const current = saved ?? await getProjectIntegration(integration.projectKey, integration.provider)
  if (!sameConnection(integration, current)) throw new Error('integration_changed')
  if (saved || isUsable(current)) return decryptToken(current.accessTokenCiphertext)
  throw refusal ?? new Error('integration_changed')
}
