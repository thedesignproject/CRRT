import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireUser } from '../../_lib/auth.js'
import {
  assertGitHubUserInstallationAccess,
  createGitHubAppInstallationToken,
  listUserInstallationRepositories,
  verifyGitHubAppReuseAuthState,
  verifyGitHubAppSetupAuthState,
  type GitHubAppReuseAuthState,
  type GitHubAppSetupAuthState,
  type InstalledGitHubRepo,
} from '../../_lib/github-app.js'
import { getStringQuery, handleOptions, jsonError, methodNotAllowed } from '../../_lib/http.js'
import { exchangeJiraCode, getJiraDestinations, verifyJiraOAuthState, type JiraOAuthState } from '../../_lib/jira.js'
import { exchangeLinearCode, getLinearWorkspace, verifyLinearOAuthState, type LinearOAuthState } from '../../_lib/linear.js'
import { completeMcpGithubFlow } from '../../_lib/mcp-github-flow.js'
import {
  deleteGitHubUserInstallation,
  getGithubConnectionVersion,
  getGitHubUserInstallation,
  getProject,
  getProjectMember,
  upsertGitHubUserInstallation,
  upsertProjectIntegration,
} from '../../_lib/store.js'
import { decryptToken, encryptToken } from '../../_lib/tokens.js'
import { exchangeGitHubCode } from '../../_lib/widget-github-auth.js'

type Owner = { projectKey: string; userId: string; exp: number }
/** A verified provider result that nothing has been saved from yet. */
type Pending = Owner & { account: string } & (
  | {
    provider: 'github'
    installation: Parameters<typeof upsertGitHubUserInstallation>[0]
    repositories: InstalledGitHubRepo[]
    mcpFlow?: GitHubAppSetupAuthState['mcpFlow']
  }
  | { provider: 'linear' | 'jira'; integration: Parameters<typeof upsertProjectIntegration>[0] }
)

async function readGitHub(state: GitHubAppSetupAuthState | GitHubAppReuseAuthState, code: string): Promise<Pending> {
  const { projectKey, userId, exp, mcpFlow } = state
  const reuseRef = 'installationRef' in state ? state.installationRef : null
  try {
    const installationId = 'installationId' in state
      ? state.installationId
      : (await getGitHubUserInstallation(userId, state.installationRef))?.installationId
    if (!installationId) throw new Error('github_installation_inaccessible')
    const accessToken = await exchangeGitHubCode(code)
    const account = await assertGitHubUserInstallationAccess(accessToken, installationId)
    return {
      provider: 'github', projectKey, userId, exp, mcpFlow,
      account: `@${account.login}`,
      installation: {
        userId,
        installationId,
        githubAccountId: account.id,
        githubAccountLogin: account.login,
        githubAccountType: account.type,
      },
      repositories: await listUserInstallationRepositories(accessToken, installationId),
    }
  } catch (error) {
    if (reuseRef && error instanceof Error && error.message === 'github_installation_inaccessible') {
      await deleteGitHubUserInstallation(userId, reuseRef)
        .catch(() => console.error('GitHub installation cleanup failed'))
    }
    throw error
  }
}

async function readLinear({ projectKey, userId, exp, redirectUri }: LinearOAuthState, code: string): Promise<Pending> {
  const tokens = await exchangeLinearCode(code, redirectUri)
  const workspace = await getLinearWorkspace(tokens.accessToken)
  const firstTeam = workspace.teams[0] ?? null
  return {
    provider: 'linear', projectKey, userId, exp,
    account: workspace.name,
    integration: {
      projectKey,
      provider: 'linear',
      accessTokenCiphertext: encryptToken(tokens.accessToken),
      refreshTokenCiphertext: tokens.refreshToken ? encryptToken(tokens.refreshToken) : null,
      tokenExpiresAt: tokens.expiresAt,
      grantedScopes: tokens.grantedScopes,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      containerId: firstTeam?.id ?? null,
      containerName: firstTeam ? `${firstTeam.key} · ${firstTeam.name}` : null,
      createdBy: userId,
    },
  }
}

async function readJira({ projectKey, userId, exp, redirectUri }: JiraOAuthState, code: string): Promise<Pending> {
  const tokens = await exchangeJiraCode(code, redirectUri)
  const first = (await getJiraDestinations(tokens.accessToken))[0]
  if (!first) throw new Error('jira_project_unavailable')
  return {
    provider: 'jira', projectKey, userId, exp,
    account: first.siteName,
    integration: {
      projectKey,
      provider: 'jira',
      accessTokenCiphertext: encryptToken(tokens.accessToken),
      refreshTokenCiphertext: tokens.refreshToken ? encryptToken(tokens.refreshToken) : null,
      tokenExpiresAt: tokens.expiresAt,
      workspaceId: first.cloudId,
      workspaceName: first.siteName,
      containerId: first.projectId,
      containerName: `${first.projectKey} · ${first.projectName}`,
      createdBy: userId,
    },
  }
}

/** Checks who the attempt belongs to without contacting the provider or saving anything. */
function openAttempt(body: Record<string, unknown>): { owner: Owner; read: () => Promise<Pending> } | null {
  const confirmation = getStringQuery(body.confirmation)
  if (confirmation) {
    try {
      const pending = JSON.parse(decryptToken(confirmation)) as Pending
      return pending.exp < Date.now() / 1000 ? null : { owner: pending, read: async () => pending }
    } catch {
      return null
    }
  }
  const code = getStringQuery(body.code)
  const state = getStringQuery(body.state)
  if (!code || !state) return null
  if (body.provider === 'github') {
    const owner = verifyGitHubAppSetupAuthState(state) ?? verifyGitHubAppReuseAuthState(state)
    return owner && { owner, read: () => readGitHub(owner, code) }
  }
  if (body.provider === 'linear') {
    const owner = verifyLinearOAuthState(state)
    return owner && { owner, read: () => readLinear(owner, code) }
  }
  if (body.provider === 'jira') {
    const owner = verifyJiraOAuthState(state)
    return owner && { owner, read: () => readJira(owner, code) }
  }
  return null
}

async function save(pending: Pending) {
  if (pending.provider !== 'github') {
    await upsertProjectIntegration(pending.integration)
    return {}
  }
  const { projectKey, userId, installation, repositories, mcpFlow } = pending
  const installationToken = createGitHubAppInstallationToken({
    projectKey,
    userId,
    installationId: installation.installationId,
    expectedConnectionVersion: await getGithubConnectionVersion(projectKey),
  })
  if (mcpFlow) await completeMcpGithubFlow(mcpFlow, userId, projectKey, { installationToken, repositories })
  await upsertGitHubUserInstallation(installation)
  return mcpFlow ? {} : { installationToken, repositories, githubAccountLogin: installation.githubAccountLogin }
}

/**
 * Finishes a GitHub, Linear or Jira connection for the signed-in user who started it.
 * Without `confirmed`, it returns what would be connected and an encrypted `confirmation` to send back.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, ['POST', 'OPTIONS'])) return
  if (req.method !== 'POST') return methodNotAllowed(req, res, ['POST', 'OPTIONS'])
  const user = await requireUser(req, res)
  if (!user) return

  res.setHeader('Cache-Control', 'no-store')
  const body = (req.body ?? {}) as Record<string, unknown>
  const attempt = openAttempt(body)
  if (!attempt) return jsonError(req, res, 400, 'This connection link is no longer valid. Start again from CRRT or your agent.')
  const { projectKey, userId } = attempt.owner
  if (userId !== user.userId) {
    return jsonError(req, res, 403, 'A different CRRT account started this connection, so nothing was connected. Sign in with the account that started it, then try again.')
  }

  try {
    const membership = await getProjectMember(userId, projectKey)
    if (membership?.role !== 'admin') return jsonError(req, res, 403, 'You need to be a project admin to connect this project.')
    const pending = await attempt.read()
    // Agent-started connections always show the review first.
    const agentStarted = pending.provider === 'github' && Boolean(pending.mcpFlow)
    if (!getStringQuery(body.confirmation) && (body.confirmed !== true || agentStarted)) {
      return res.status(200).json({
        account: pending.account,
        repositoryCount: pending.provider === 'github' ? pending.repositories.length : undefined,
        projectName: (await getProject(projectKey))?.name ?? projectKey,
        confirmation: encryptToken(JSON.stringify(pending)),
      })
    }
    return res.status(200).json(await save(pending))
  } catch (error) {
    const reason = error instanceof Error ? error.message : ''
    if (reason === 'github_installation_inaccessible') {
      return jsonError(req, res, 403, 'This GitHub account cannot use that installation. Start again and choose another account.')
    }
    if (reason === 'github_flow_unavailable') {
      return jsonError(req, res, 409, 'This request expired or was already finished. Return to your agent, or ask it for a new link.')
    }
    console.error('Integration connection failed')
    return jsonError(req, res, 502, 'The connection could not be finished. Start again from CRRT or your agent.', error)
  }
}
