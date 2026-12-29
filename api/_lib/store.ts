import { randomUUID } from 'node:crypto'
import { parsePlanFailure } from './billing/plan-errors.js'
import { getPrivilegedHeaders, getServiceSupabase } from './supabase.js'
import { issueScreenshotUrl } from './issue-screenshot.js'
import { signScreenshot } from './screenshot-storage.js'
import {
  AdminQueryError,
  decodeAdminCursor,
  encodeAdminCursor,
  type AdminPage,
} from './admin-pagination.js'
import { fromLegacyStatus, toLegacyStatus, type ImplementationStatus, type ReviewStatus } from './status.js'
import { effectiveProjectRole, projectCapabilities, projectFeedbackAllowed, type FeedbackVisibility, type ProjectRole, type StoredProjectRole } from './project-capabilities.js'

// Every table/storage operation in this module goes through the secret-key
// client. Every public table has RLS enabled with no permissive policy
// (migration 0004), so the anon key — which ships in the dashboard bundle —
// can't reach them directly. The secret-key client bypasses RLS; each
// function below enforces its own scoping (project membership, user_id, project
// key) and callers gate access via `requireUser` / `requireProjectMembership`
// in `api/`.
const getSupabase = getServiceSupabase

type CommentRow = {
  created_by_user_id?: string | null
  id: string
  project_id: string
  url: string | null
  x: number | null
  y: number | null
  element: string | null
  comment: string
  status: string | null
  implementation_status: ImplementationStatus | null
  claimed_by_agent_id: string | null
  image_url: string | null
  source?: string | null
  visibility?: CommentVisibility | null
  screenshot_storage_path?: string | null
  author_name: string | null
  target_type: string | null
  anchor: Record<string, unknown> | null
  github_issue_number?: number | null
  github_issue_url?: string | null
  github_issue_created_at?: string | null
  github_issue_lease_token?: string | null
  github_issue_lease_expires_at?: string | null
  github_issue_uncertain_at?: string | null
  comment_external_work?: PublicCommentExternalWorkRow[]
  created_at: string
  updated_at: string | null
}

// Single source of truth for comment selects — an omission here (or a
// hand-rolled select list elsewhere) silently drops fields from responses.
const COMMENT_COLUMNS =
  'id, project_id, created_by_user_id, url, x, y, element, comment, status, implementation_status, claimed_by_agent_id, image_url, source, visibility, screenshot_storage_path, author_name, target_type, anchor, created_at, updated_at'
const COMMENT_GITHUB_ISSUE_COLUMNS =
  `${COMMENT_COLUMNS}, github_issue_number, github_issue_url, github_issue_created_at, github_issue_lease_token, github_issue_lease_expires_at, github_issue_uncertain_at`
const COMMENT_PROJECT_EXTERNAL_WORK_COLUMNS =
  `${COMMENT_GITHUB_ISSUE_COLUMNS}, comment_external_work(state, provider, external_id, external_key, external_url, lifecycle_status, closed_at, created_at, updated_at)`

type ProjectRow = {
  public_key: string
  slug: string
  name: string
  widget_private?: boolean
  feedback_access?: string
  allowed_origins: string[] | null
  created_at: string
  updated_at: string
}

const PROJECT_COLUMNS = 'public_key, slug, name, allowed_origins, widget_private, feedback_access, created_at, updated_at'

type ProjectMemberRow = {
  project_key: string
  user_id: string
  role: StoredProjectRole
  is_owner: boolean
}

export type ProjectMemberRole = ProjectRole
export type CommentVisibility = FeedbackVisibility

type RepoConfigRow = {
  project_key: string
  repo_url: string | null
  github_owner: string | null
  github_repo: string | null
  github_installation_id: string | null
  local_path: string | null
  default_branch: string | null
  install_command: string | null
  dev_command: string | null
  test_command: string | null
  build_command: string | null
  agent_instructions: string | null
}

type GitHubUserInstallationRow = {
  id: string
  user_id: string
  installation_id: string
  github_account_id: string
  github_account_login: string
  github_account_type: 'User' | 'Organization'
  last_verified_at: string
}

export type ExternalIntegrationProvider = 'linear' | 'jira'
export type ExternalWorkProvider = 'github' | ExternalIntegrationProvider

type PublicCommentExternalWorkRow = Pick<CommentExternalWorkRow,
  'state' | 'provider' | 'external_id' | 'external_key' | 'external_url' | 'lifecycle_status' | 'last_sync_error' | 'closed_at' | 'created_at' | 'updated_at'
>

type ProjectIntegrationRow = {
  id: string
  project_key: string
  provider: ExternalIntegrationProvider
  access_token_ciphertext: string
  refresh_token_ciphertext: string | null
  token_expires_at: string | null
  granted_scopes: string | null
  workspace_id: string
  workspace_name: string
  container_id: string | null
  container_name: string | null
  created_by: string
  created_at: string
  updated_at: string
}

type CommentExternalWorkRow = {
  id: string
  project_id: string
  comment_id: string
  provider: ExternalWorkProvider
  state: 'creating' | 'created'
  workspace_id: string | null
  container_id: string | null
  external_id: string | null
  external_key: string | null
  external_url: string | null
  lease_token: string
  lease_expires_at: string
  uncertain_at: string | null
  lifecycle_status: 'active' | 'closing' | 'closed' | 'failed' | 'blocked'
  sync_lease_token: string | null
  sync_lease_expires_at: string | null
  last_sync_error: string | null
  closed_at: string | null
  created_at: string
  updated_at: string
}

const REPO_CONFIG_COLUMNS =
  'project_key, repo_url, github_owner, github_repo, github_installation_id, local_path, default_branch, install_command, dev_command, test_command, build_command, agent_instructions'

const GITHUB_USER_INSTALLATION_COLUMNS =
  'id, user_id, installation_id, github_account_id, github_account_login, github_account_type, last_verified_at'

const PROJECT_INTEGRATION_COLUMNS =
  'id, project_key, provider, access_token_ciphertext, refresh_token_ciphertext, token_expires_at, granted_scopes, workspace_id, workspace_name, container_id, container_name, created_by, created_at, updated_at'
const COMMENT_EXTERNAL_WORK_COLUMNS =
  'id, project_id, comment_id, provider, state, workspace_id, container_id, external_id, external_key, external_url, lease_token, lease_expires_at, uncertain_at, lifecycle_status, sync_lease_token, sync_lease_expires_at, last_sync_error, closed_at, created_at, updated_at'

export type ExternalWorkSyncAction = 'retry' | 'reconnect' | 'check_permissions' | 'check_issue' | 'configure_workflow' | null

function externalWorkSyncAction(
  status: CommentExternalWorkRow['lifecycle_status'],
  errorCode: string | null,
): ExternalWorkSyncAction {
  if (status === 'failed') return 'retry'
  if (status !== 'blocked' || !errorCode) return null
  if (errorCode.includes('not_connected') || errorCode.includes('reauthorization_required')) return 'reconnect'
  if (errorCode.includes('permission_denied')) return 'check_permissions'
  if (errorCode.includes('identity_invalid') || errorCode.includes('not_found') || errorCode.includes('resource_not_found')) return 'check_issue'
  if (
    errorCode.includes('transition')
    || errorCode.includes('state_unavailable')
    || errorCode.includes('status_invalid')
  ) return 'configure_workflow'
  return 'retry'
}

function mapProjectIntegration(row: ProjectIntegrationRow) {
  return {
    id: row.id,
    projectKey: row.project_key,
    provider: row.provider,
    accessTokenCiphertext: row.access_token_ciphertext,
    refreshTokenCiphertext: row.refresh_token_ciphertext,
    tokenExpiresAt: row.token_expires_at,
    grantedScopes: row.granted_scopes,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    containerId: row.container_id,
    containerName: row.container_name,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapCommentExternalWork(row: CommentExternalWorkRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    commentId: row.comment_id,
    provider: row.provider,
    state: row.state,
    workspaceId: row.workspace_id,
    containerId: row.container_id,
    externalId: row.external_id,
    externalKey: row.external_key,
    externalUrl: row.external_url,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at,
    uncertainAt: row.uncertain_at,
    lifecycleStatus: row.lifecycle_status,
    syncLeaseToken: row.sync_lease_token,
    syncLeaseExpiresAt: row.sync_lease_expires_at,
    lastSyncError: row.last_sync_error,
    syncAction: externalWorkSyncAction(row.lifecycle_status, row.last_sync_error),
    closedAt: row.closed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapGitHubUserInstallation(row: GitHubUserInstallationRow) {
  return {
    id: row.id,
    installationId: row.installation_id,
    githubAccountId: row.github_account_id,
    githubAccountLogin: row.github_account_login,
    githubAccountType: row.github_account_type,
    lastVerifiedAt: row.last_verified_at,
  }
}

function publicGitHubUserInstallation(row: GitHubUserInstallationRow) {
  const mapped = mapGitHubUserInstallation(row)
  return {
    id: mapped.id,
    githubAccountLogin: mapped.githubAccountLogin,
    githubAccountType: mapped.githubAccountType,
    lastVerifiedAt: mapped.lastVerifiedAt,
  }
}

type ShareRow = {
  id: string
  project_id: string
  scope_type: 'page' | 'selection'
  scope_page_url: string | null
  slug: string
  access_token_hash: string
  access_token_ciphertext: string
  created_by: string
  expires_at: string
  revoked_at: string | null
  created_at: string
}

type PresenceRow = {
  share_id: string
  agent_id: string
  status: string
  summary: string | null
  last_seen_at: string
}

type EventRow = {
  id: number
  share_id: string
  comment_id: string | null
  actor_type: string
  actor_id: string
  event_type: string
  payload: Record<string, unknown>
  created_at: string
}

export type StoredComment = {
  createdByUserId?: string | null
  id: string
  projectId: string
  pageUrl: string | null
  selector: string | null
  x: number | null
  y: number | null
  body: string
  visibility?: CommentVisibility
  reviewStatus: ReviewStatus
  implementationStatus: ImplementationStatus
  claimedByAgentId: string | null
  imageUrl: string | null
  authorName: string | null
  targetType: 'element_point' | 'text_range'
  anchor: Record<string, unknown> | null
  createdAt: string
  updatedAt: string
  githubIssue?: {
    issueNumber: number
    issueUrl: string
    createdAt: string
  } | null
  externalWork?: Array<{
    provider: ExternalWorkProvider
    externalId: string
    externalKey: string
    externalUrl: string
    lifecycleStatus: CommentExternalWorkRow['lifecycle_status']
    syncAction: ExternalWorkSyncAction
    closedAt: string | null
    createdAt: string
    updatedAt: string
  }>
}

export function mapComment(row: CommentRow): StoredComment {
  return {
    createdByUserId: row.created_by_user_id,
    id: row.id,
    projectId: row.project_id,
    pageUrl: row.url,
    selector: row.element,
    x: row.x,
    y: row.y,
    body: row.comment,
    visibility: row.visibility ?? 'shared',
    reviewStatus: fromLegacyStatus(row.status),
    implementationStatus: row.implementation_status || 'unassigned',
    claimedByAgentId: row.claimed_by_agent_id,
    imageUrl: row.image_url || null,
    authorName: row.author_name || null,
    targetType: row.target_type === 'text_range' ? ('text_range' as const) : ('element_point' as const),
    anchor: row.anchor ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  }
}

function mapProjectComment(row: CommentRow) {
  const githubIssue = row.github_issue_number && row.github_issue_url && row.github_issue_created_at
    ? {
        issueNumber: row.github_issue_number,
        issueUrl: row.github_issue_url,
        createdAt: row.github_issue_created_at,
      }
    : null
  const externalWork = row.comment_external_work
    ?.filter((work) => work.state === 'created' && work.external_id && work.external_key && work.external_url)
    .map((work) => ({
      provider: work.provider,
      externalId: work.external_id!,
      externalKey: work.external_key!,
      externalUrl: work.external_url!,
      lifecycleStatus: work.lifecycle_status,
      syncAction: externalWorkSyncAction(work.lifecycle_status, work.last_sync_error),
      closedAt: work.closed_at,
      createdAt: work.created_at,
      updatedAt: work.updated_at,
    }))
  if (githubIssue && externalWork && !externalWork.some((work) => work.provider === 'github')) {
    externalWork.push({
      provider: 'github',
      externalId: String(githubIssue.issueNumber),
      externalKey: `#${githubIssue.issueNumber}`,
      externalUrl: githubIssue.issueUrl,
      lifecycleStatus: 'active',
      syncAction: null,
      closedAt: null,
      createdAt: githubIssue.createdAt,
      updatedAt: githubIssue.createdAt,
    })
  }
  return {
    ...mapComment(row),
    githubIssue,
    ...(externalWork ? { externalWork } : {}),
  }
}

async function mapProjectCommentWithPrivateImage(
  client: ReturnType<typeof getServiceSupabase>,
  row: CommentRow,
  includeExternalWork = true,
) {
  const comment = includeExternalWork ? mapProjectComment(row) : mapComment(row)
  if (!row.screenshot_storage_path) return comment
  const { data, error } = await signScreenshot(client, row.screenshot_storage_path)
  if (error && error.message !== 'Object not found') throw new Error(`Screenshot signing failed: ${error.message}`)
  return { ...comment, imageUrl: data?.signedUrl ?? null }
}

function mapProject(row: ProjectRow): { publicKey: string; slug: string; name: string; allowedOrigins: string[]; widgetPrivate?: boolean; feedbackAccess?: 'team' | 'admins'; createdAt: string; updatedAt: string } {
  return {
    publicKey: row.public_key,
    slug: row.slug,
    name: row.name,
    allowedOrigins: row.allowed_origins ?? [],
    widgetPrivate: row.widget_private === true,
    feedbackAccess: row.feedback_access === 'admins' ? 'admins' as const : 'team' as const,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapRepoConfig(row: RepoConfigRow | null) {
  if (!row) return null
  const githubConnectionStatus = !row.repo_url
    ? 'disconnected'
    : row.github_installation_id
      ? 'connected'
      : 'reconnect_required'
  return {
    projectKey: row.project_key,
    repoUrl: row.repo_url,
    githubOwner: row.github_owner,
    githubRepo: row.github_repo,
    githubConnectionStatus,
    localPath: row.local_path,
    defaultBranch: row.default_branch,
    installCommand: row.install_command,
    devCommand: row.dev_command,
    testCommand: row.test_command,
    buildCommand: row.build_command,
    agentInstructions: row.agent_instructions,
  }
}

function mapShare(row: ShareRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    scopeType: row.scope_type,
    scopePageUrl: row.scope_page_url,
    slug: row.slug,
    accessTokenHash: row.access_token_hash,
    accessTokenCiphertext: row.access_token_ciphertext,
    createdBy: row.created_by,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }
}

function mapPresence(row: PresenceRow) {
  return {
    shareId: row.share_id,
    agentId: row.agent_id,
    status: row.status,
    summary: row.summary,
    lastSeenAt: row.last_seen_at,
  }
}

function mapEvent(row: EventRow) {
  return {
    id: row.id,
    shareId: row.share_id,
    commentId: row.comment_id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    eventType: row.event_type,
    payload: row.payload || {},
    createdAt: row.created_at,
  }
}

export async function listProjectsForUser(userId: string, options: { after?: string; limit?: number; name?: string } = {}) {
  const supabase = getSupabase()
  let membershipQuery = supabase
    .from('project_members')
    .select('project_key, user_id, role, is_owner, projects!inner(name)')
    .eq('user_id', userId)
  if (options.after) membershipQuery = membershipQuery.gt('project_key', options.after)
  if (options.name) membershipQuery = membershipQuery.eq('projects.name', options.name)
  if (options.limit) membershipQuery = membershipQuery.order('project_key').limit(options.limit)
  const { data: memberRows, error: memberError } = await membershipQuery

  if (memberError) throw new Error(memberError.message)
  const memberships = (memberRows || []) as ProjectMemberRow[]
  const keys = memberships.map((row) => row.project_key)
  if (keys.length === 0) return []

  const { data, error } = await supabase
    .from('projects')
    .select(PROJECT_COLUMNS)
    .in('public_key', keys)
    .order('created_at', { ascending: true })

  if (error) throw new Error(error.message)
  const accessByProject = new Map(memberships.map((membership) => {
    const role = effectiveProjectRole(membership.role, membership.is_owner)
    return [membership.project_key, { role, capabilities: projectCapabilities(role) }]
  }))
  return (data || []).map((row) => ({
    ...mapProject(row as ProjectRow),
    ...accessByProject.get((row as ProjectRow).public_key),
    capabilities: projectFeedbackAllowed(accessByProject.get((row as ProjectRow).public_key)!.role, (row as ProjectRow).widget_private, (row as ProjectRow).feedback_access) ? accessByProject.get((row as ProjectRow).public_key)!.capabilities : ['feedback:create'],
  }))
}

// An agent counts as live when its presence was seen within this window. write_agent_presence uses the same 90 seconds.
export const AGENT_LIVE_MS = 90_000

// Open count and live-agent flag for every project whose feedback the user may read.
export async function listProjectActivity(userId: string) {
  const { data, error } = await getSupabase().rpc('project_activity', {
    p_actor: userId,
    p_live_since: new Date(Date.now() - AGENT_LIVE_MS).toISOString(),
  } as never)
  if (error) throw new Error(error.message)
  const rows = data as Array<{ project_key: string; open_count: number; agent_live: boolean }>
  return new Map(rows.map((row) => [row.project_key, { openCount: row.open_count, agentLive: row.agent_live }]))
}

type AgentRunRow = {
  share_id: string; project_key: string; agent_id: string; started_at: string; ended_at: string
  steps: number; comments_completed: number; outcome: 'running' | 'completed' | 'blocked' | 'stopped'
}

// Past and live agent runs (one per agent per share) in the given projects, newest first.
export async function listAgentRuns(projectKeys: string[], limit: number) {
  const { data, error } = await getSupabase().rpc('agent_runs', {
    p_projects: projectKeys,
    p_live_since: new Date(Date.now() - AGENT_LIVE_MS).toISOString(),
    p_limit: limit,
  } as never)
  if (error) throw new Error(error.message)
  return (data as AgentRunRow[]).map((row) => ({
    id: `${row.share_id}:${row.agent_id}`,
    projectKey: row.project_key,
    // MCP agents are stored as mcp:{workId}:{agentId}; show the agent's own id.
    agentLabel: row.agent_id.replace(/^mcp:[^:]*:/, ''),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    steps: row.steps,
    commentsCompleted: row.comments_completed,
    outcome: row.outcome,
  }))
}

export async function getWorkspaceName(userId: string) {
  const { data, error } = await getSupabase().from('workspaces').select('name').eq('user_id', userId).maybeSingle()
  if (error) throw new Error(error.message)
  return (data as { name: string } | null)?.name ?? null
}

export async function setWorkspaceName(userId: string, name: string) {
  const { error } = await getSupabase().from('workspaces')
    .upsert({ user_id: userId, name, updated_at: new Date().toISOString() })
  if (error) throw new Error(error.message)
}

type BrainRuleRow = { id: string; project_key: string | null; title: string; body: string; author_user_id: string | null; created_at: string; updated_at: string }
const RULE_COLUMNS = 'id, project_key, title, body, author_user_id, created_at, updated_at'
const toBrainRule = (row: BrainRuleRow) => ({
  id: row.id, title: row.title, body: row.body, projectKey: row.project_key,
  authorUserId: row.author_user_id, createdAt: row.created_at, updatedAt: row.updated_at,
})

// Rules applying to projects whose feedback the actor may read; narrowed to one project or one rule.
export async function listBrainRulesFor(actorUserId: string, projectKey: string | null, ruleId?: string) {
  let query = getSupabase().rpc('brain_rules_for', { p_actor: actorUserId, p_project_key: projectKey } as never).select(RULE_COLUMNS)
  if (ruleId) query = query.eq('id', ruleId)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data as unknown as BrainRuleRow[]).map(toBrainRule)
}

// The user's own workspace rules, then the rules of projects whose feedback they may read,
// each with how many next steps an agent completed following it.
export async function listRulesForUser(userId: string) {
  const [own, applying] = await Promise.all([
    getSupabase().from('brain_rules').select(RULE_COLUMNS).eq('owner_user_id', userId).is('project_key', null).order('created_at'),
    listBrainRulesFor(userId, null),
  ])
  if (own.error) throw new Error(own.error.message)
  const ownRules = (own.data as BrainRuleRow[]).map(toBrainRule)
  const mine = new Set(ownRules.map((rule) => rule.id))
  // Everything your projects' agents follow, other owners' workspace rules included; `mine` marks your own workspace's.
  const rules = [...ownRules, ...applying.filter((rule) => !mine.has(rule.id))]
  const cited = await getSupabase().from('next_step_rule_citations').select('rule_id').in('rule_id', rules.map((rule) => rule.id))
  if (cited.error) throw new Error(cited.error.message)
  const counts = new Map<string, number>()
  for (const { rule_id } of cited.data as Array<{ rule_id: string }>) counts.set(rule_id, (counts.get(rule_id) ?? 0) + 1)
  return rules.map((rule) => ({ ...rule, mine: mine.has(rule.id), citations: counts.get(rule.id) ?? 0 }))
}

export async function getBrainRuleScope(ruleId: string) {
  const { data, error } = await getSupabase().from('brain_rules').select('owner_user_id, project_key').eq('id', ruleId).maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { owner_user_id: string; project_key: string | null } | null
  return row && { ownerUserId: row.owner_user_id, projectKey: row.project_key }
}

// A project rule belongs to the project owner's workspace; a workspace rule to its author.
export async function createBrainRule(authorUserId: string, projectKey: string | null, title: string, body: string) {
  let ownerUserId = authorUserId
  if (projectKey) {
    const owner = await getSupabase().from('project_members').select('user_id').eq('project_key', projectKey).eq('is_owner', true).single()
    if (owner.error) throw new Error(owner.error.message)
    ownerUserId = (owner.data as { user_id: string }).user_id
  }
  const { data, error } = await getSupabase().from('brain_rules')
    .insert({ owner_user_id: ownerUserId, project_key: projectKey, title, body, author_user_id: authorUserId })
    .select(RULE_COLUMNS).single()
  if (error) throw new Error(error.message)
  return toBrainRule(data as BrainRuleRow)
}

export async function updateBrainRule(ruleId: string, patch: { title?: string; body?: string }) {
  const { data, error } = await getSupabase().from('brain_rules')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('id', ruleId).select(RULE_COLUMNS).single()
  if (error) throw new Error(error.message)
  return toBrainRule(data as BrainRuleRow)
}

export async function deleteBrainRule(ruleId: string) {
  const { error } = await getSupabase().from('brain_rules').delete().eq('id', ruleId)
  if (error) throw new Error(error.message)
}

export type NextStep = {
  id: string; title: string; tag: string; status: 'open' | 'paused'; createdAt: string
  comments: Array<{ id: string; body: string; authorName: string | null }>
  requesters: string[]
  citations: Array<{ ruleId: string; title: string }>
  conflict: { ruleId: string | null; ruleTitle: string | null; question: string; decision: 'keep_rule' | 'update_rule' | null } | null
}

// Groups the project's Ready for Agent comments into next steps, then lists the open and paused ones.
export async function listNextSteps(projectKey: string) {
  const { data, error } = await getSupabase().rpc('sync_next_steps', { p_project: projectKey } as never)
  if (error) throw new Error(error.message)
  return data as NextStep[]
}

// A step's project and status, and its linked comments not yet in testing or done.
export async function getNextStep(stepId: string) {
  const { data, error } = await getSupabase().from('next_steps')
    .select('project_key, status, next_step_comments(comment_id, comments(implementation_status))').eq('id', stepId).maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { project_key: string; status: string; next_step_comments: Array<{ comment_id: string; comments: { implementation_status: string | null } }> } | null
  return row && {
    projectKey: row.project_key, status: row.status,
    incompleteCommentIds: row.next_step_comments.filter((link) => !['ready_for_testing', 'done'].includes(link.comments.implementation_status ?? '')).map((link) => link.comment_id),
  }
}

// Pauses a step that is not done on a conflict with a rule; false when it is done or gone.
export async function pauseNextStep(stepId: string, ruleId: string, question: string) {
  const { data, error } = await getSupabase().from('next_steps')
    .update({ status: 'paused', conflict_rule_id: ruleId, conflict_question: question, conflict_decision: null, updated_at: new Date().toISOString() })
    .eq('id', stepId).neq('status', 'done').select('id').maybeSingle()
  if (error) throw new Error(error.message)
  return !!data
}

// Records the user's answer and reopens a paused step; false when it is no longer paused.
export async function answerNextStepConflict(stepId: string, decision: 'keep_rule' | 'update_rule') {
  const { data, error } = await getSupabase().from('next_steps')
    .update({ status: 'open', conflict_decision: decision, updated_at: new Date().toISOString() })
    .eq('id', stepId).eq('status', 'paused').select('id').maybeSingle()
  if (error) throw new Error(error.message)
  return !!data
}

export async function citeNextStepRules(stepId: string, ruleIds: string[], agentId: string) {
  if (!ruleIds.length) return
  const { error } = await getSupabase().from('next_step_rule_citations')
    .upsert(ruleIds.map((ruleId) => ({ next_step_id: stepId, rule_id: ruleId, agent_id: agentId })), { onConflict: 'next_step_id,rule_id', ignoreDuplicates: true })
  if (error) throw new Error(error.message)
}

export async function getProjectMember(
  userId: string,
  projectKey: string,
): Promise<{ role: StoredProjectRole; isOwner?: boolean; feedbackAllowed?: boolean } | null> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_members')
    .select('project_key, user_id, role, is_owner, projects(widget_private,feedback_access)')
    .eq('user_id', userId)
    .eq('project_key', projectKey)
    .maybeSingle()

  if (error) throw new Error(error.message)
  if (!data) return null
  const member = data as ProjectMemberRow
  const project = (data as unknown as { projects: { widget_private: boolean; feedback_access: string } }).projects
  return { role: member.role, isOwner: member.is_owner, feedbackAllowed: projectFeedbackAllowed(effectiveProjectRole(member.role, member.is_owner), project?.widget_private, project?.feedback_access) }
}

export async function isProjectMember(userId: string, projectKey: string): Promise<boolean> {
  return (await getProjectMember(userId, projectKey)) !== null
}

type ProjectMemberDetailRow = {
  user_id: string
  role: StoredProjectRole
  is_owner: boolean
  created_at: string
}

/**
 * List a project's members with their emails resolved. The membership table
 * only stores user ids; emails come from the auth admin API (see
 * `getUserEmailsByIds`), and degrade to null when the service key is absent.
 */
export async function listProjectMembers(projectKey: string, feedbackOnly = false) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_members')
    .select('user_id, role, is_owner, created_at, projects(widget_private,feedback_access)')
    .eq('project_key', projectKey)
    .order('created_at', { ascending: true })

  if (error) throw new Error(error.message)
  const rows = ((data || []) as unknown as Array<ProjectMemberDetailRow & { projects?: { widget_private: boolean; feedback_access: string } }>).filter((row) => !feedbackOnly || projectFeedbackAllowed(effectiveProjectRole(row.role, row.is_owner), row.projects?.widget_private, row.projects?.feedback_access))
  const emails = await getUserEmailsByIds(rows.map((r) => r.user_id))
  return rows.map((r) => ({
    userId: r.user_id,
    email: emails[r.user_id] ?? null,
    role: r.is_owner ? 'owner' as const : r.role,
    createdAt: r.created_at,
  }))
}

export async function listProjectMemberIds(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_members')
    .select('user_id, role, is_owner, projects(widget_private,feedback_access)')
    .eq('project_key', projectKey)

  if (error) throw new Error(error.message)
  return ((data || []) as unknown as Array<{ user_id: string; role: StoredProjectRole; is_owner: boolean; projects?: { widget_private: boolean; feedback_access: string } }>).filter((row) => projectFeedbackAllowed(effectiveProjectRole(row.role, row.is_owner), row.projects?.widget_private, row.projects?.feedback_access)).map((row) => row.user_id)
}

/**
 * Remove a member from a project. Requires the actor to still be an admin and
 * refuses to remove the owner. Returns false when the target wasn't in the
 * project so callers can map that to a 404. The owner is always backed by the
 * database `admin` role, so no separate last-admin guard is needed.
 *
 * The count + delete run inside the `remove_project_member` DB function (see
 * migration 0014) which locks the project's membership rows before checking
 * the actor and target — doing either check here would race with concurrent role
 * changes and removals.
 */
export async function removeProjectMember(
  projectKey: string,
  actorUserId: string,
  targetUserId: string,
): Promise<boolean> {
  const supabase = getSupabase()
  const { data, error } = await supabase.rpc('remove_project_member', {
    p_project_key: projectKey,
    p_actor_user_id: actorUserId,
    p_target_user_id: targetUserId,
  })

  if (error) throw new Error(error.message)
  if (data === 'forbidden') throw new Error('forbidden')
  if (data === 'owner_protected') throw new Error('owner_protected')
  if (data === 'not_found') return false
  if (data === 'removed') return true
  throw new Error('invalid_remove_result')
}

export type ProjectMemberRoleChange = {
  projectKey: string
  userId: string
  previousRole: ProjectMemberRole
  role: ProjectMemberRole
  changed: boolean
}

function isProjectMemberRole(value: unknown): value is ProjectMemberRole {
  return value === 'owner' || value === 'admin' || value === 'member' || value === 'guest'
}

export async function changeProjectMemberRole(input: {
  projectKey: string
  actorUserId: string
  targetUserId: string
  role: ProjectMemberRole
}): Promise<ProjectMemberRoleChange> {
  const supabase = getSupabase()
  const { data, error } = await supabase.rpc('change_project_member_role', {
    p_project_key: input.projectKey,
    p_actor_user_id: input.actorUserId,
    p_target_user_id: input.targetUserId,
    p_role: input.role,
  })
  if (error) throw new Error(error.message)

  const result = (data ?? {}) as {
    status?: string
    previousRole?: ProjectMemberRole
    role?: ProjectMemberRole
    changed?: boolean
  }
  if (result.status === 'not_found') throw new Error('not_found')
  if (result.status === 'forbidden') throw new Error('forbidden')
  if (result.status === 'owner_required') throw new Error('owner_required')
  if (result.status === 'owner_protected') throw new Error('owner_protected')
  if (result.status === 'invalid_role') throw new Error('invalid_role')
  const expectedChanged = result.status === 'updated'
  if (
    (result.status !== 'updated' && result.status !== 'unchanged')
    || !isProjectMemberRole(result.previousRole)
    || !isProjectMemberRole(result.role)
    || typeof result.changed !== 'boolean'
    || result.changed !== expectedChanged
    || (expectedChanged ? result.previousRole === result.role : result.previousRole !== result.role)
  ) throw new Error('invalid_role_change_result')

  return {
    projectKey: input.projectKey,
    userId: input.targetUserId,
    previousRole: result.previousRole,
    role: result.role,
    changed: result.changed,
  }
}

/**
 * Resolve auth.users ids to emails via the secret-key admin API. Mirrors
 * `findUserIdByEmail`'s graceful fallback: returns an empty map (all emails
 * null at the call site) when the service key / URL is missing or a lookup
 * fails, rather than throwing.
 */
export async function getUserEmailsByIds(ids: string[]): Promise<Record<string, string | null>> {
  const result: Record<string, string | null> = {}
  const unique = Array.from(new Set(ids))
  if (unique.length === 0) return result
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  const url = process.env.SUPABASE_URL
  if (!secretKey || !url) return result

  await Promise.all(
    unique.map(async (id) => {
      try {
        const res = await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
          headers: getPrivilegedHeaders(secretKey),
        })
        if (!res.ok) return
        const body = (await res.json()) as { email?: string }
        if (body.email) result[id] = body.email
      } catch {
        /* leave unresolved; surfaces as null email */
      }
    }),
  )
  return result
}

export type AdminUser = {
  id: string
  email: string | null
  createdAt: string
  lastSignInAt: string | null
  emailConfirmedAt: string | null
  projectsAsAdminCount: number
  projectsAsMemberCount: number
  superAdmin: boolean
}

/**
 * Super-admin view: every auth user, newest first, with how many projects each
 * belongs to. Users come from the auth admin API (paged); project counts come
 * from the `admin_user_project_counts` RPC (migration 0007), which aggregates
 * `project_members` in the DB so a large membership table can't be truncated by
 * PostgREST's row cap and miscount.
 */
type AdminUserCursor = { kind: 'users'; page: number; limit: number; lastId: string }

function parseAdminUserCursor(cursor: string | undefined, limit: number): AdminUserCursor {
  if (!cursor) return { kind: 'users', page: 1, limit, lastId: '' }
  const value = decodeAdminCursor(cursor) as Partial<AdminUserCursor> | null
  if (
    !value || value.kind !== 'users' || !Number.isInteger(value.page) || Number(value.page) < 2
    || value.limit !== limit || typeof value.lastId !== 'string' || !value.lastId
  ) throw new AdminQueryError('Invalid cursor')
  return value as AdminUserCursor
}

export async function listAllUsers(options: {
  limit: number
  cursor?: string
}): Promise<AdminPage<AdminUser>> {
  const supabase = getSupabase()
  const position = parseAdminUserCursor(options.cursor, options.limit)
  const { data, error } = await supabase.auth.admin.listUsers({
    page: position.page,
    perPage: options.limit,
  })
  if (error) throw new Error(error.message)
  const users = data?.users ?? []
  const ids = users.map((user) => user.id)
  let metricRows: unknown[] = []
  if (ids.length > 0) {
    const { data: metrics, error: metricsError } = await supabase
      .from('admin_user_metrics')
      .select('user_id, admin_project_count, member_project_count, super_admin')
      .in('user_id', ids)
    if (metricsError) throw new Error(metricsError.message)
    metricRows = metrics ?? []
  }
  type MetricRow = {
    user_id: string
    admin_project_count: number
    member_project_count: number
    super_admin: boolean
  }
  const metricsByUser = new Map(
    (metricRows as MetricRow[]).map((row) => [row.user_id, row]),
  )
  const items = users.map((u) => {
    const metrics = metricsByUser.get(u.id)
    return {
      id: u.id,
      email: u.email ?? null,
      createdAt: u.created_at,
      lastSignInAt: u.last_sign_in_at ?? null,
      emailConfirmedAt: u.email_confirmed_at ?? null,
      projectsAsAdminCount: Number(metrics?.admin_project_count ?? 0),
      projectsAsMemberCount: Number(metrics?.member_project_count ?? 0),
      superAdmin: metrics?.super_admin ?? false,
    }
  })
  const nextPage = typeof data?.nextPage === 'number' ? data.nextPage : null
  const hasMore = nextPage !== null && items.length > 0
  return {
    items,
    hasMore,
    nextCursor: hasMore
      ? encodeAdminCursor({
          kind: 'users', page: nextPage, limit: options.limit, lastId: items[items.length - 1].id,
        })
      : null,
  }
}

export type AdminProjectMember = {
  email: string
  role: StoredProjectRole
}

export type AdminProject = {
  publicKey: string
  name: string
  createdAt: string
  commentCount: number
  commentStatusCounts: { pending: number; accepted: number; rejected: number }
  implementationStatusCounts: {
    unassigned: number; claimed: number; inProgress: number; blocked: number; readyForTesting: number; done: number
  }
  feedbackShareCount: number
  commentedUrlCount: number
  firstCommentAt: string
  lastCommentAt: string
  claimed: boolean
  members: AdminProjectMember[]
}

export const ADMIN_PROJECT_SORTS = [
  'lastCommentAt', 'createdAt', 'commentCount', 'feedbackShareCount', 'commentedUrlCount',
] as const
export type AdminProjectSort = typeof ADMIN_PROJECT_SORTS[number]
export type AdminSortDirection = 'asc' | 'desc'

type AdminProjectCursor = {
  kind: 'projects'
  sort: AdminProjectSort
  direction: AdminSortDirection
  value: string | number
  id: string
}

const PROJECT_SORT_COLUMNS: Record<AdminProjectSort, string> = {
  lastCommentAt: 'last_comment_at',
  createdAt: 'created_at',
  commentCount: 'comment_count',
  feedbackShareCount: 'feedback_share_count',
  commentedUrlCount: 'commented_url_count',
}

/**
 * Super-admin view: every project that has received at least one comment,
 * ordered by most-recent comment, capped at `ADMIN_PROJECT_LIMIT`. Per project:
 * comment count, latest comment time, whether it's been claimed
 * (`claimable === false`), and every member with their role + resolved email
 * (admins are the owners; this also lets the dashboard scope projects to any
 * member).
 *
 * Comment count + latest-per-project are aggregated by the
 * `admin_projects_with_comments` RPC (migration 0007) rather than scanning the
 * whole `comments` table in Node, so a large table can't be truncated by
 * PostgREST's row cap and yield wrong counts / a partial project set.
 */
export async function listProjectsWithComments(options: {
  limit: number
  cursor?: string
  sort: AdminProjectSort
  direction: AdminSortDirection
}): Promise<AdminPage<AdminProject>> {
  const supabase = getSupabase()

  type AdminProjectRow = {
    public_key: string
    name: string
    claimable: boolean
    created_at: string
    comment_count: number
    pending_comment_count: number
    accepted_comment_count: number
    rejected_comment_count: number
    unassigned_comment_count: number
    claimed_comment_count: number
    in_progress_comment_count: number
    blocked_comment_count: number
    ready_for_testing_comment_count: number
    done_comment_count: number
    feedback_share_count: number
    commented_url_count: number
    first_comment_at: string
    last_comment_at: string
  }
  const column = PROJECT_SORT_COLUMNS[options.sort]
  let cursor: AdminProjectCursor | undefined
  if (options.cursor) {
    const value = decodeAdminCursor(options.cursor) as Partial<AdminProjectCursor> | null
    if (
      !value || value.kind !== 'projects' || value.sort !== options.sort
      || value.direction !== options.direction || !['string', 'number'].includes(typeof value.value)
      || typeof value.id !== 'string' || !value.id
    ) throw new AdminQueryError('Invalid cursor')
    cursor = value as AdminProjectCursor
  }
  let query = supabase
    .from('admin_project_metrics')
    .select('public_key, name, claimable, created_at, comment_count, pending_comment_count, accepted_comment_count, rejected_comment_count, unassigned_comment_count, claimed_comment_count, in_progress_comment_count, blocked_comment_count, ready_for_testing_comment_count, done_comment_count, feedback_share_count, commented_url_count, first_comment_at, last_comment_at')
  if (cursor) {
    const operator = options.direction === 'asc' ? 'gt' : 'lt'
    query = query.or(
      `${column}.${operator}.${cursor.value},and(${column}.eq.${cursor.value},public_key.${operator}.${cursor.id})`,
    )
  }
  const { data: projectRows, error: projectError } = await query
    .order(column, { ascending: options.direction === 'asc' })
    .order('public_key', { ascending: options.direction === 'asc' })
    .limit(options.limit + 1)
  if (projectError) throw new Error(projectError.message)

  const projects = ((projectRows || []) as AdminProjectRow[]).slice(0, options.limit)
  const hasMore = (projectRows?.length ?? 0) > options.limit
  if (projects.length === 0) return { items: [], nextCursor: null, hasMore: false }
  const keys = projects.map((p) => p.public_key)

  const { data: memberRows, error: memberError } = await supabase
    .from('project_members')
    .select('project_key, user_id, role')
    .in('project_key', keys)
  if (memberError) throw new Error(memberError.message)

  type MemberRow = { project_key: string; user_id: string; role: StoredProjectRole }
  const rows = (memberRows || []) as MemberRow[]
  const membersByProject = new Map<string, MemberRow[]>()
  for (const row of rows) {
    const list = membersByProject.get(row.project_key) ?? []
    list.push(row)
    membersByProject.set(row.project_key, list)
  }
  const emails = await getUserEmailsByIds(rows.map((r) => r.user_id))

  const items = projects.map((row) => {
    const members = (membersByProject.get(row.public_key) ?? [])
      .map((m) => ({ email: emails[m.user_id], role: m.role }))
      .filter((m): m is AdminProjectMember => Boolean(m.email))
    return {
      publicKey: row.public_key,
      name: row.name,
      createdAt: row.created_at,
      commentCount: Number(row.comment_count),
      commentStatusCounts: {
        pending: Number(row.pending_comment_count),
        accepted: Number(row.accepted_comment_count),
        rejected: Number(row.rejected_comment_count),
      },
      implementationStatusCounts: {
        unassigned: Number(row.unassigned_comment_count),
        claimed: Number(row.claimed_comment_count),
        inProgress: Number(row.in_progress_comment_count),
        blocked: Number(row.blocked_comment_count),
        readyForTesting: Number(row.ready_for_testing_comment_count),
        done: Number(row.done_comment_count),
      },
      feedbackShareCount: Number(row.feedback_share_count),
      commentedUrlCount: Number(row.commented_url_count),
      firstCommentAt: row.first_comment_at,
      lastCommentAt: row.last_comment_at,
      claimed: row.claimable === false,
      members,
    }
  })
  const last = items[items.length - 1]
  return {
    items,
    hasMore,
    nextCursor: hasMore ? encodeAdminCursor({
      kind: 'projects', sort: options.sort, direction: options.direction,
      value: last[options.sort], id: last.publicKey,
    }) : null,
  }
}

export type AdminStats = {
  accounts: number
  projects: number
  comments: number
  shares: number
  activeAgentPresence: number
  signups: { last24Hours: number; last7Days: number; last30Days: number }
}

export async function getAdminStats(now = new Date()): Promise<AdminStats> {
  const supabase = getSupabase()
  const countTable = async (table: string) => {
    const { count, error } = await supabase
      .from(table)
      .select('*', { count: 'exact', head: true })
    if (error) throw new Error(error.message)
    return count ?? 0
  }
  const loadAuthStats = async () => {
    const createdTimes: number[] = []
    let page = 1
    let total: number | null = null
    for (;;) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 })
      if (error) throw new Error(error.message)
      const users = data?.users ?? []
      if (typeof data?.total === 'number') total = data.total
      createdTimes.push(...users.map((user) => Date.parse(user.created_at)))
      if (typeof data?.nextPage !== 'number') break
      page = data.nextPage
    }
    const since = (days: number) => now.getTime() - days * 24 * 60 * 60 * 1000
    return {
      accounts: total ?? createdTimes.length,
      last24Hours: createdTimes.filter((created) => created >= since(1)).length,
      last7Days: createdTimes.filter((created) => created >= since(7)).length,
      last30Days: createdTimes.filter((created) => created >= since(30)).length,
    }
  }
  const presenceCutoff = new Date(now.getTime() - 60_000).toISOString()
  const presencePromise = supabase
    .from('agent_presence')
    .select('*', { count: 'exact', head: true })
    .gte('last_seen_at', presenceCutoff)
  const [auth, projects, comments, shares, presenceResult] = await Promise.all([
    loadAuthStats(), countTable('projects'), countTable('comments'), countTable('feedback_shares'),
    presencePromise,
  ])
  if (presenceResult.error) throw new Error(presenceResult.error.message)
  return {
    accounts: auth.accounts,
    projects,
    comments,
    shares,
    activeAgentPresence: presenceResult.count ?? 0,
    signups: {
      last24Hours: auth.last24Hours,
      last7Days: auth.last7Days,
      last30Days: auth.last30Days,
    },
  }
}

/**
 * Atomically create a new project and assign its owner.
 * The database function serializes creation by project key and commits
 * the project, repo config, and admin-backed owner membership together.
 */
export async function claimProject(
  userId: string,
  projectKey: string,
  name?: string,
): Promise<ReturnType<typeof mapProject>> {
  const supabase = getSupabase()
  const { data, error } = await supabase.rpc('claim_project', {
    p_user_id: userId,
    p_project_key: projectKey,
    p_name: name ?? null,
  })
  if (error) throw new Error(error.message)

  const result = (data ?? {}) as { status?: string; project?: unknown }
  if (result.status === 'not_found') throw new Error('not_found')
  if (result.status === 'already_claimed') throw new Error('already_claimed')
  if (result.status !== 'claimed' || !isClaimedProjectRow(result.project, projectKey)) {
    throw new Error('invalid_claim_result')
  }
  return mapProject(result.project)
}

function isClaimedProjectRow(value: unknown, projectKey: string): value is ProjectRow {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<ProjectRow>
  return row.public_key === projectKey
    && typeof row.slug === 'string'
    && typeof row.name === 'string'
    && (row.allowed_origins === null
      || (Array.isArray(row.allowed_origins) && row.allowed_origins.every((origin) => typeof origin === 'string')))
    && typeof row.created_at === 'string'
    && typeof row.updated_at === 'string'
}

/** Slugify a display name into a candidate project key (matches the dashboard's rule). */
export function slugifyProjectKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** A project key is 1–63 chars of lowercase alphanumerics and single internal hyphens. */
export function isValidProjectKey(key: string): boolean {
  return key.length >= 1 && key.length <= 63 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)
}

/** True when no project row already owns this key (free to create). */
export async function isProjectKeyAvailable(projectKey: string): Promise<boolean> {
  return (await getProject(projectKey)) === null
}

/**
 * Return `base` if free, else `base-<suffix>` with a short random suffix,
 * probing until one is available. Throws `no_available_key` if it can't find
 * a free key within a bounded number of attempts.
 */
export async function suggestAvailableProjectKey(base: string): Promise<string> {
  if (await isProjectKeyAvailable(base)) return base
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = `${base}-${Math.random().toString(36).slice(2, 6)}`
    if (await isProjectKeyAvailable(candidate)) return candidate
  }
  throw new Error('no_available_key')
}

export async function getProject(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('projects')
    .select(PROJECT_COLUMNS)
    .eq('public_key', projectKey)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapProject(data as ProjectRow) : null
}

/**
 * Update a project's mutable settings (display name, origin allowlist —
 * public_key and slug are immutable). Returns the updated project, or null
 * when no project matched the key so the caller can map that to a 404.
 */
export async function updateProject(projectKey: string, patch: { name?: string; allowedOrigins?: string[]; widgetPrivate?: boolean; feedbackAccess?: 'team' | 'admins' }, actorUserId: string) {
  const supabase = getSupabase()
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.name !== undefined) update.name = patch.name
  if (patch.allowedOrigins !== undefined) update.allowed_origins = patch.allowedOrigins
  if (patch.widgetPrivate !== undefined) update.widget_private = patch.widgetPrivate
  if (patch.feedbackAccess !== undefined) update.feedback_access = patch.feedbackAccess

  const { data, error } = await supabase.rpc('update_project_settings', {
    p_project: projectKey, p_actor: actorUserId, p_patch: update,
  } as never).select(PROJECT_COLUMNS)

  if (error) throw new Error(error.message)
  const rows = data as ProjectRow[] | null
  if (!rows || rows.length === 0) return null
  return mapProject(rows[0])
}

/** Deletes a project its owner asked to delete, with its data (see delete_owned_project). */
export async function deleteOwnedProject(projectKey: string, actorUserId: string) {
  const { data, error } = await getSupabase().rpc('delete_owned_project', { p_project: projectKey, p_actor: actorUserId } as never)
  if (error) throw new Error(error.message)
  return data as 'deleted' | 'not_found' | 'forbidden'
}

export async function ensurePublicProject(publicKey: string) {
  const existing = await getProject(publicKey)
  if (existing) return existing

  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('projects')
    .insert([{
      public_key: publicKey,
      slug: publicKey,
      name: publicKey,
      allowed_origins: [],
    }] as never)
    .select(PROJECT_COLUMNS)
    .single()

  if (error) {
    // 23505 = unique_violation. Concurrent insert won the race; refetch.
    if (error.code === '23505') {
      const refetched = await getProject(publicKey)
      if (refetched) return refetched
    }
    throw new Error(error.message)
  }

  const { error: repoError } = await supabase
    .from('project_repo_configs')
    .insert([{
      project_key: publicKey,
      default_branch: 'main',
    }] as never)

  if (repoError && repoError.code !== '23505') {
    throw new Error(repoError.message)
  }

  return mapProject(data as ProjectRow)
}

export async function getRepoConfig(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_repo_configs')
    .select(REPO_CONFIG_COLUMNS)
    .eq('project_key', projectKey)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return mapRepoConfig(data as RepoConfigRow | null)
}

export async function getGithubIssueConnection(projectKey: string) {
  const { data, error } = await getSupabase()
    .from('project_repo_configs')
    .select('github_owner, github_repo, github_installation_id, github_connection_version')
    .eq('project_key', projectKey)
    .maybeSingle()

  if (error) throw new Error(error.message)
  const row = data as {
    github_owner: string | null
    github_repo: string | null
    github_installation_id: string | null
    github_connection_version: number
  } | null
  if (!row?.github_owner || !row.github_repo || !row.github_installation_id) return null
  return {
    owner: row.github_owner,
    repo: row.github_repo,
    installationId: row.github_installation_id,
    connectionVersion: row.github_connection_version,
  }
}

export async function getGithubConnectionVersion(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_repo_configs')
    .select('github_connection_version')
    .eq('project_key', projectKey)
    .maybeSingle()

  if (error) throw new Error(error.message)
  const version = (data as { github_connection_version?: unknown } | null)?.github_connection_version
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : 0
}

export async function getProjectIntegration(projectKey: string, provider: ExternalIntegrationProvider) {
  const { data, error } = await getSupabase()
    .from('project_integrations')
    .select(PROJECT_INTEGRATION_COLUMNS)
    .eq('project_key', projectKey)
    .eq('provider', provider)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as ProjectIntegrationRow | null
  // A row without credentials only records a disconnect.
  return row?.access_token_ciphertext ? mapProjectIntegration(row) : null
}

/** Changes on every connect and disconnect, but not on token refreshes or destination changes. */
export async function getProjectIntegrationVersion(projectKey: string, provider: ExternalIntegrationProvider) {
  const { data, error } = await getSupabase()
    .from('project_integrations')
    .select('id')
    .eq('project_key', projectKey)
    .eq('provider', provider)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return (data as { id: string } | null)?.id ?? null
}

/** Saves connection `id` only over version `replaces`. Repeating a save that already worked does nothing. */
export async function saveProjectIntegration(input: {
  id: string
  replaces: string | null
  projectKey: string
  provider: ExternalIntegrationProvider
  accessTokenCiphertext: string
  refreshTokenCiphertext: string | null
  tokenExpiresAt: string | null
  grantedScopes?: string | null
  workspaceId: string
  workspaceName: string
  containerId: string
  containerName: string
  createdBy: string
}) {
  const row = {
    id: input.id,
    project_key: input.projectKey,
    provider: input.provider,
    access_token_ciphertext: input.accessTokenCiphertext,
    refresh_token_ciphertext: input.refreshTokenCiphertext,
    token_expires_at: input.tokenExpiresAt,
    granted_scopes: input.grantedScopes ?? null,
    workspace_id: input.workspaceId,
    workspace_name: input.workspaceName,
    container_id: input.containerId,
    container_name: input.containerName,
    created_by: input.createdBy,
    updated_at: new Date().toISOString(),
  } as never
  const { data, error } = input.replaces
    ? await getSupabase().from('project_integrations').update(row).eq('id', input.replaces).select('id')
    : await getSupabase().from('project_integrations').insert(row).select('id')
  // 23505: another connection was made since this one was prepared.
  if (error && error.code !== '23505') throw new Error(error.message)
  if (data?.length) return
  if ((await getProjectIntegration(input.projectKey, input.provider))?.id !== input.id) throw new Error('integration_changed')
}

/** Destination changes apply only to the connection `id` they were chosen for. */
export async function updateProjectIntegrationDestination(
  id: string,
  containerId: string,
  containerName: string,
) {
  const { data, error } = await getSupabase()
    .from('project_integrations')
    .update({ container_id: containerId, container_name: containerName, updated_at: new Date().toISOString() } as never)
    .eq('id', id)
    .select(PROJECT_INTEGRATION_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapProjectIntegration(data as ProjectIntegrationRow) : null
}

export async function updateProjectIntegrationWorkspaceDestination(input: {
  id: string
  workspaceId: string
  workspaceName: string
  containerId: string
  containerName: string
}) {
  const { data, error } = await getSupabase()
    .from('project_integrations')
    .update({
      workspace_id: input.workspaceId,
      workspace_name: input.workspaceName,
      container_id: input.containerId,
      container_name: input.containerName,
      updated_at: new Date().toISOString(),
    } as never)
    .eq('id', input.id)
    .select(PROJECT_INTEGRATION_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapProjectIntegration(data as ProjectIntegrationRow) : null
}

/** Saves refreshed tokens only while the expiry they were refreshed for is still stored; every refresh changes it. */
export async function updateProjectIntegrationTokens(input: {
  id: string
  replacesExpiry: string
  accessTokenCiphertext: string
  refreshTokenCiphertext: string | null
  tokenExpiresAt: string | null
  grantedScopes?: string | null
}) {
  const update: Record<string, unknown> = {
    access_token_ciphertext: input.accessTokenCiphertext,
    refresh_token_ciphertext: input.refreshTokenCiphertext,
    token_expires_at: input.tokenExpiresAt,
    updated_at: new Date().toISOString(),
  }
  if (input.grantedScopes !== undefined) update.granted_scopes = input.grantedScopes
  const { data, error } = await getSupabase()
    .from('project_integrations')
    .update(update as never)
    .eq('id', input.id)
    .eq('token_expires_at', input.replacesExpiry)
    .select(PROJECT_INTEGRATION_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapProjectIntegration(data as ProjectIntegrationRow) : null
}

export async function deleteProjectIntegration(projectKey: string, provider: ExternalIntegrationProvider) {
  // Erase the credentials but keep a new version, so an earlier confirmation cannot reconnect it.
  const { error } = await getSupabase().from('project_integrations').update({
    id: randomUUID(),
    access_token_ciphertext: '',
    refresh_token_ciphertext: null,
    token_expires_at: null,
    granted_scopes: null,
    workspace_id: '',
    workspace_name: '',
    container_id: null,
    container_name: null,
    updated_at: new Date().toISOString(),
  } as never).eq('project_key', projectKey).eq('provider', provider)
  if (!error) return
  if (parsePlanFailure(error.message)?.resource !== 'subscription') throw new Error(error.message)
  // A lapsed plan refuses updates and new connections, but people can always disconnect.
  // shortcut: this drops the version, so a confirmation from the last 10 minutes works again if the plan resumes; keep versions in their own table if that matters.
  const removed = await getSupabase().from('project_integrations').delete().eq('project_key', projectKey).eq('provider', provider)
  if (removed.error) throw new Error(removed.error.message)
}

export async function getCommentExternalWork(commentId: string, provider: ExternalWorkProvider) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .eq('comment_id', commentId)
    .eq('provider', provider)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapCommentExternalWork(data as CommentExternalWorkRow) : null
}

export async function listCommentExternalWork(commentId: string) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .eq('comment_id', commentId)
    .eq('state', 'created')
  if (error) throw new Error(error.message)
  return ((data ?? []) as CommentExternalWorkRow[]).map(mapCommentExternalWork)
}

export async function ensureGithubExternalWork(input: {
  projectId: string
  commentId: string
  owner: string
  repo: string
  issueNumber: number
  issueUrl: string
  createdAt: string
  leaseToken: string
}) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .upsert({
      project_id: input.projectId,
      comment_id: input.commentId,
      provider: 'github',
      state: 'created',
      workspace_id: input.owner,
      container_id: `${input.owner}/${input.repo}`,
      external_id: String(input.issueNumber),
      external_key: `#${input.issueNumber}`,
      external_url: input.issueUrl,
      lease_token: input.leaseToken,
      lease_expires_at: input.createdAt,
      lifecycle_status: 'active',
      updated_at: new Date().toISOString(),
    } as never, { onConflict: 'comment_id,provider', ignoreDuplicates: true })
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
    ? mapCommentExternalWork(data as CommentExternalWorkRow)
    : getCommentExternalWork(input.commentId, 'github')
}

export async function claimExternalWorkClose(id: string, leaseToken: string) {
  const now = new Date()
  const leaseExpiresAt = new Date(now.getTime() + 120_000).toISOString()
  const update = {
    lifecycle_status: 'closing',
    sync_lease_token: leaseToken,
    sync_lease_expires_at: leaseExpiresAt,
    last_sync_error: null,
    updated_at: now.toISOString(),
  }
  const client = getSupabase()
  const { data, error } = await client
    .from('comment_external_work')
    .update(update as never)
    .eq('id', id)
    .eq('state', 'created')
    .in('lifecycle_status', ['active', 'failed', 'blocked'])
    .is('sync_lease_token', null)
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (data) return mapCommentExternalWork(data as CommentExternalWorkRow)

  const { data: reclaimed, error: reclaimError } = await getSupabase()
    .from('comment_external_work')
    .update(update as never)
    .eq('id', id)
    .eq('state', 'created')
    .eq('lifecycle_status', 'closing')
    .lt('sync_lease_expires_at', now.toISOString())
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (reclaimError) throw new Error(reclaimError.message)
  return reclaimed ? mapCommentExternalWork(reclaimed as CommentExternalWorkRow) : null
}

export async function cancelExternalWorkClose(id: string, leaseToken: string) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .update({
      lifecycle_status: 'active',
      sync_lease_token: null,
      sync_lease_expires_at: null,
      last_sync_error: null,
      updated_at: new Date().toISOString(),
    } as never)
    .eq('id', id)
    .eq('state', 'created')
    .eq('sync_lease_token', leaseToken)
    .eq('lifecycle_status', 'closing')
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapCommentExternalWork(data as CommentExternalWorkRow) : null
}

export async function completeExternalWorkClose(id: string, leaseToken: string) {
  const now = new Date().toISOString()
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .update({
      lifecycle_status: 'closed',
      sync_lease_token: null,
      sync_lease_expires_at: null,
      last_sync_error: null,
      closed_at: now,
      updated_at: now,
    } as never)
    .eq('id', id)
    .eq('state', 'created')
    .eq('sync_lease_token', leaseToken)
    .eq('lifecycle_status', 'closing')
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapCommentExternalWork(data as CommentExternalWorkRow) : null
}

export async function failExternalWorkClose(
  id: string,
  leaseToken: string,
  errorCode: string,
  blocked = false,
) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .update({
      lifecycle_status: blocked ? 'blocked' : 'failed',
      sync_lease_token: null,
      sync_lease_expires_at: null,
      last_sync_error: errorCode,
      updated_at: new Date().toISOString(),
    } as never)
    .eq('id', id)
    .eq('state', 'created')
    .eq('sync_lease_token', leaseToken)
    .eq('lifecycle_status', 'closing')
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapCommentExternalWork(data as CommentExternalWorkRow) : null
}

export async function claimCommentExternalWork(input: {
  projectId: string
  commentId: string
  provider: ExternalWorkProvider
  leaseToken: string
}) {
  const now = new Date()
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .insert({
      project_id: input.projectId,
      comment_id: input.commentId,
      provider: input.provider,
      state: 'creating',
      lease_token: input.leaseToken,
      lease_expires_at: new Date(now.getTime() + 120_000).toISOString(),
      updated_at: now.toISOString(),
    } as never)
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error && (error as { code?: string }).code !== '23505') throw new Error(error.message)
  if (data) return mapCommentExternalWork(data as CommentExternalWorkRow)
  const existing = await getCommentExternalWork(input.commentId, input.provider)
  if (
    existing?.state !== 'creating'
    || existing.uncertainAt
    || Date.parse(existing.leaseExpiresAt) >= now.getTime()
  ) return existing

  // A process that died before marking the result uncertain could not have
  // contacted the external provider yet, so its expired lease is safe to take.
  const { data: reclaimed, error: reclaimError } = await getSupabase()
    .from('comment_external_work')
    .update({
      lease_token: input.leaseToken,
      lease_expires_at: new Date(now.getTime() + 120_000).toISOString(),
      updated_at: now.toISOString(),
    } as never)
    .eq('id', existing.id)
    .eq('lease_token', existing.leaseToken)
    .eq('state', 'creating')
    .is('uncertain_at', null)
    .lt('lease_expires_at', now.toISOString())
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (reclaimError) throw new Error(reclaimError.message)
  return reclaimed
    ? mapCommentExternalWork(reclaimed as CommentExternalWorkRow)
    : getCommentExternalWork(input.commentId, input.provider)
}

export async function markCommentExternalWorkUncertain(id: string, leaseToken: string) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .update({ uncertain_at: new Date().toISOString(), updated_at: new Date().toISOString() } as never)
    .eq('id', id)
    .eq('lease_token', leaseToken)
    .eq('state', 'creating')
    .select('id')
    .maybeSingle()
  if (error) throw new Error(error.message)
  return Boolean(data)
}

export async function finalizeCommentExternalWork(input: {
  id: string
  leaseToken: string
  externalId: string
  externalKey: string
  externalUrl: string
  workspaceId: string
  containerId: string
}) {
  const { data, error } = await getSupabase()
    .from('comment_external_work')
    .update({
      state: 'created',
      workspace_id: input.workspaceId,
      container_id: input.containerId,
      external_id: input.externalId,
      external_key: input.externalKey,
      external_url: input.externalUrl,
      updated_at: new Date().toISOString(),
    } as never)
    .eq('id', input.id)
    .eq('lease_token', input.leaseToken)
    .eq('state', 'creating')
    .select(COMMENT_EXTERNAL_WORK_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapCommentExternalWork(data as CommentExternalWorkRow) : null
}

export async function releaseCommentExternalWork(id: string, leaseToken: string) {
  const { error } = await getSupabase()
    .from('comment_external_work')
    .delete()
    .eq('id', id)
    .eq('lease_token', leaseToken)
    .eq('state', 'creating')
  if (error) throw new Error(error.message)
}

export async function listGitHubUserInstallations(userId: string) {
  const { data, error } = await getSupabase()
    .from('github_user_installations')
    .select(GITHUB_USER_INSTALLATION_COLUMNS)
    .eq('user_id', userId)
    .order('github_account_login')

  if (error) throw new Error(error.message)
  return ((data ?? []) as GitHubUserInstallationRow[]).map(publicGitHubUserInstallation)
}

export async function getGitHubUserInstallation(userId: string, installationRef: string) {
  const { data, error } = await getSupabase()
    .from('github_user_installations')
    .select(GITHUB_USER_INSTALLATION_COLUMNS)
    .eq('user_id', userId)
    .eq('id', installationRef)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapGitHubUserInstallation(data as GitHubUserInstallationRow) : null
}

export async function upsertGitHubUserInstallation(input: {
  userId: string
  installationId: string
  githubAccountId: string
  githubAccountLogin: string
  githubAccountType: 'User' | 'Organization'
}) {
  const now = new Date().toISOString()
  const { data, error } = await getSupabase()
    .from('github_user_installations')
    .upsert([{
      user_id: input.userId,
      installation_id: input.installationId,
      github_account_id: input.githubAccountId,
      github_account_login: input.githubAccountLogin,
      github_account_type: input.githubAccountType,
      last_verified_at: now,
      updated_at: now,
    }] as never, { onConflict: 'user_id,installation_id' })
    .select(GITHUB_USER_INSTALLATION_COLUMNS)
    .single()

  if (error) throw new Error(error.message)
  return mapGitHubUserInstallation(data as GitHubUserInstallationRow)
}

export async function deleteGitHubUserInstallation(userId: string, installationRef: string) {
  const { error } = await getSupabase()
    .from('github_user_installations')
    .delete()
    .eq('user_id', userId)
    .eq('id', installationRef)

  if (error) throw new Error(error.message)
}

export function normalizeGitHubRepoUrl(value: string): {
  repoUrl: string
  githubOwner: string
  githubRepo: string
} | null {
  const raw = value.trim()
  if (!raw) return null

  let owner = ''
  let repo = ''
  const shorthand = raw.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)$/)
  if (shorthand) {
    owner = shorthand[1]
    repo = shorthand[2]
  } else {
    try {
      const parsed = new URL(raw)
      if (parsed.hostname.toLowerCase() !== 'github.com') return null
      const parts = parsed.pathname.split('/').filter(Boolean)
      if (parts.length < 2) return null
      owner = parts[0]
      repo = parts[1]
    } catch {
      return null
    }
  }

  const normalizedRepo = repo.replace(/\.git$/i, '')
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(normalizedRepo)) {
    return null
  }

  return {
    repoUrl: `https://github.com/${owner}/${normalizedRepo}`,
    githubOwner: owner,
    githubRepo: normalizedRepo,
  }
}

export async function connectGithubRepo(
  projectKey: string,
  userId: string,
  repoUrl: string,
  installationId: string,
  expectedVersion: number,
) {
  const normalized = normalizeGitHubRepoUrl(repoUrl)
  if (!normalized) throw new Error('invalid_github_repo')

  const { data, error } = await getSupabase()
    .rpc('write_github_repo_connection_if_admin', {
      p_project_key: projectKey,
      p_user_id: userId,
      p_expected_version: expectedVersion,
      p_repo_url: normalized.repoUrl,
      p_github_owner: normalized.githubOwner,
      p_github_repo: normalized.githubRepo,
      p_github_installation_id: installationId,
    } as never)
    .select(REPO_CONFIG_COLUMNS)
    .maybeSingle()

  if (error) throw new Error(error.message)
  if (!data) throw new Error('stale_connection_attempt')
  return mapRepoConfig(data as RepoConfigRow)
}

const MAX_CONNECTION_WRITE_ATTEMPTS = 3

async function disconnectGithubRepoWithRetry(projectKey: string, userId: string) {
  const supabase = getSupabase()

  for (let attempt = 0; attempt < MAX_CONNECTION_WRITE_ATTEMPTS; attempt += 1) {
    const version = await getGithubConnectionVersion(projectKey)
    const { data, error } = await supabase
      .rpc('write_github_repo_connection_if_admin', {
        p_project_key: projectKey,
        p_user_id: userId,
        p_expected_version: version,
        p_repo_url: null,
        p_github_owner: null,
        p_github_repo: null,
        p_github_installation_id: null,
      } as never)
      .select(REPO_CONFIG_COLUMNS)
      .maybeSingle()

    if (error) throw new Error(error.message)
    if (data) return mapRepoConfig(data as RepoConfigRow)
  }

  throw new Error('stale_connection_attempt')
}

export async function disconnectGithubRepo(projectKey: string, userId: string) {
  return disconnectGithubRepoWithRetry(projectKey, userId)
}

export type RepoConfigPatch = {
  repoUrl?: string | null
  localPath?: string | null
  devCommand?: string | null
  testCommand?: string | null
  agentInstructions?: string | null
}

export async function updateRepoConfig(projectKey: string, patch: RepoConfigPatch) {
  const supabase = getSupabase()
  // Only touch the columns the caller provided: `undefined` leaves a field
  // as-is, `null` clears it. The upsert's ON CONFLICT UPDATE only sets the
  // supplied columns, so unrelated fields survive partial patches.
  const update: Record<string, unknown> = {
    project_key: projectKey,
    updated_at: new Date().toISOString(),
  }

  if (patch.repoUrl !== undefined) {
    const normalized = patch.repoUrl === null ? null : normalizeGitHubRepoUrl(patch.repoUrl)
    if (patch.repoUrl !== null && !normalized) throw new Error('invalid_github_repo')
    update.repo_url = normalized?.repoUrl ?? null
    update.github_owner = normalized?.githubOwner ?? null
    update.github_repo = normalized?.githubRepo ?? null
  }
  if (patch.localPath !== undefined) update.local_path = patch.localPath
  if (patch.devCommand !== undefined) update.dev_command = patch.devCommand
  if (patch.testCommand !== undefined) update.test_command = patch.testCommand
  if (patch.agentInstructions !== undefined) update.agent_instructions = patch.agentInstructions

  const { data, error } = await supabase
    .from('project_repo_configs')
    .upsert(update as never, { onConflict: 'project_key' })
    .select('project_key, repo_url, github_owner, github_repo, local_path, default_branch, install_command, dev_command, test_command, build_command, agent_instructions')
    .single()

  if (error) throw new Error(error.message)
  return mapRepoConfig(data as RepoConfigRow)
}

export async function createPublicComment(input: {
  userId?: string
  projectKey: string
  pageUrl: string
  x: number
  y: number
  selector: string
  body: string
  imageUrl?: string | null
  screenshotStoragePath?: string
  authorName?: string | null
  targetType?: 'element_point' | 'text_range'
  anchor?: Record<string, unknown> | null
}) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('comments')
    .insert([{
      project_id: input.projectKey,
      visibility: 'shared',
      url: input.pageUrl,
      x: input.x,
      y: input.y,
      element: input.selector,
      comment: input.body,
      status: 'pending',
      implementation_status: 'unassigned',
      created_by: 'public',
      created_by_user_id: input.userId ?? null,
      image_url: input.imageUrl ?? null,
      screenshot_storage_path: input.screenshotStoragePath ?? null,
      author_name: input.authorName ?? null,
      target_type: input.targetType ?? 'element_point',
      anchor: input.anchor ?? null,
      updated_at: new Date().toISOString(),
    }] as never)
    .select(COMMENT_COLUMNS)
    .single()

  if (error) throw new Error(error.message)
  return mapProjectCommentWithPrivateImage(supabase, data as CommentRow, false)
}

export async function reserveCommentActivityEmail(projectKey: string, cooldownSeconds: number) {
  const supabase = getSupabase()
  const safeCooldownSeconds = Number.isFinite(cooldownSeconds)
    ? Math.max(0, Math.floor(cooldownSeconds))
    : 0
  if (safeCooldownSeconds <= 0) {
    return { shouldSend: true, activityCount: 1 }
  }

  const { data, error } = await supabase
    .rpc('reserve_comment_activity_email', {
      p_project_key: projectKey,
      p_cooldown_seconds: safeCooldownSeconds,
    })
    .single()

  if (error) throw new Error(error.message)
  const row = data as { should_send: boolean; activity_count: number } | null
  if (!row) throw new Error('reserve_comment_activity_email returned no row')
  return {
    shouldSend: row.should_send,
    activityCount: Number(row.activity_count),
  }
}

export async function releaseCommentActivityEmailReservation(projectKey: string, activityCount: number) {
  const safeActivityCount = Number.isFinite(activityCount)
    ? Math.max(1, Math.floor(activityCount))
    : 1
  const { error } = await getSupabase()
    .rpc('release_comment_activity_email_reservation', {
      p_project_key: projectKey,
      p_activity_count: safeActivityCount,
    })

  if (error) throw new Error(error.message)
}

export async function listPublicComments(projectKey: string, filters: { pageUrl?: string } = {}) {
  const supabase = getSupabase()
  const { data, error } = await supabase.rpc('read_public_comments', { p_project: projectKey, p_page_url: filters.pageUrl ?? null }).select(COMMENT_COLUMNS)
  if (error) throw new Error(error.message)
  return Promise.all(((data as CommentRow[] | null) ?? []).map((row: CommentRow) => mapProjectCommentWithPrivateImage(supabase, row, false)))
}

export async function updatePublicReviewStatus(projectKey: string, commentId: string, reviewStatus: ReviewStatus) {
  const { data, error } = await getSupabase().rpc('mutate_public_comment', {
    p_project: projectKey, p_comment: commentId, p_status: toLegacyStatus(reviewStatus), p_delete: false,
  }).select(COMMENT_COLUMNS).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapComment(data as CommentRow) : null
}

export async function listComments(projectKey: string, filters: {
  userId?: string
  pageUrl?: string
  reviewStatus?: ReviewStatus
  implementationStatus?: ImplementationStatus
} = {}) {
  const supabase = getSupabase()
  let query = supabase
    .from('comments')
    .select(COMMENT_COLUMNS)
    .eq('project_id', projectKey)
    .eq('visibility', 'shared')

  if (filters.userId) query = query.eq('created_by_user_id', filters.userId).eq('source', 'widget')
  if (filters.pageUrl) query = query.eq('url', filters.pageUrl)
  if (filters.reviewStatus) query = query.eq('status', toLegacyStatus(filters.reviewStatus))
  if (filters.implementationStatus) query = query.eq('implementation_status', filters.implementationStatus)

  const { data, error } = await query.order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return Promise.all((data || []).map((row) => mapProjectCommentWithPrivateImage(supabase, row as CommentRow, false)))
}

export async function listProjectComments(projectKey: string, filters: {
  readyForAgent?: boolean
  actorUserId?: string
  pageUrl?: string
  reviewStatus?: ReviewStatus
  implementationStatus?: ImplementationStatus
  visibility?: CommentVisibility
  includeExternalWork?: boolean
  limit?: number
  cursor?: { createdAt: string; id: string }
  ids?: string[]
} = {}) {
  const supabase = getSupabase()
  const columns: string = filters.includeExternalWork === false
    ? COMMENT_COLUMNS
    : COMMENT_PROJECT_EXTERNAL_WORK_COLUMNS
  let query = (filters.actorUserId
    ? supabase.rpc('read_project_feedback', { p_project: projectKey, p_actor: filters.actorUserId } as never)
    : supabase.from('comments'))
    .select(columns)
    .eq('project_id', projectKey)

  if (filters.readyForAgent) query = query.eq('status', 'approved').or('implementation_status.is.null,implementation_status.not.in.(ready_for_testing,done)')
  if (filters.pageUrl) query = query.eq('url', filters.pageUrl)
  if (filters.reviewStatus) query = query.eq('status', toLegacyStatus(filters.reviewStatus))
  if (filters.implementationStatus) query = query.eq('implementation_status', filters.implementationStatus)
  if (filters.visibility) query = query.eq('visibility', filters.visibility)

  if (filters.ids) query = query.in('id', filters.ids)
  if (filters.cursor) query = query.or(`created_at.lt.${filters.cursor.createdAt},and(created_at.eq.${filters.cursor.createdAt},id.lt.${filters.cursor.id})`)
  query = query.order('created_at', { ascending: false })
  if (filters.limit) query = query.order('id', { ascending: false }).limit(filters.limit)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return Promise.all(((data as unknown as CommentRow[] | null) || []).map((row) => mapProjectCommentWithPrivateImage(
    supabase,
    row as unknown as CommentRow,
    filters.includeExternalWork !== false,
  )))
}

export async function getCommentForGithubIssue(projectKey: string, commentId: string, actorUserId?: string) {
  const db = getSupabase()
  const { data, error } = await (actorUserId
    ? db.rpc('read_actor_comment', { p_project: projectKey, p_actor: actorUserId, p_comment: commentId, p_capability: 'integrations:send' } as never)
    : db.from('comments'))
    .select(COMMENT_GITHUB_ISSUE_COLUMNS)
    .eq('id', commentId)
    .eq('project_id', projectKey)
    .maybeSingle()

  if (error) throw new Error(error.message)
  if (!data) return null
  const row = data as CommentRow
  return {
    ...mapProjectComment(row),
    imageUrl: row.screenshot_storage_path ? issueScreenshotUrl(row.project_id, row.id, row.screenshot_storage_path) : row.image_url,
    githubIssueLeaseToken: row.github_issue_lease_token ?? null,
    githubIssueLeaseExpiresAt: row.github_issue_lease_expires_at ?? null,
    githubIssueUncertainAt: row.github_issue_uncertain_at ?? null,
  }
}

export async function claimCommentGithubIssue(
  projectKey: string,
  commentId: string,
  leaseToken: string,
  leaseMilliseconds = 5 * 60_000,
  recovery = false,
) {
  const leaseSeconds = Number.isFinite(leaseMilliseconds)
    ? Math.ceil(leaseMilliseconds / 1_000)
    : 5 * 60
  const { data, error } = await getSupabase()
    .rpc('claim_comment_github_issue_v2', {
      p_comment_id: commentId,
      p_project_key: projectKey,
      p_lease_token: leaseToken,
      p_lease_seconds: leaseSeconds,
      p_recovery: recovery,
    } as never)
    .select(COMMENT_GITHUB_ISSUE_COLUMNS)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapProjectComment(data as CommentRow) : null
}

export async function finalizeCommentGithubIssue(
  projectKey: string,
  commentId: string,
  leaseToken: string,
  issue: { issueNumber: number; issueUrl: string; createdAt: string },
) {
  const { data, error } = await getSupabase()
    .rpc('finalize_comment_github_issue', {
      p_comment_id: commentId,
      p_project_key: projectKey,
      p_lease_token: leaseToken,
      p_issue_number: issue.issueNumber,
      p_issue_url: issue.issueUrl,
      p_issue_created_at: issue.createdAt,
    } as never)

  if (error) throw new Error(error.message)
  return data === true
}

export async function releaseCommentGithubIssue(
  projectKey: string,
  commentId: string,
  leaseToken: string,
) {
  const { data, error } = await getSupabase()
    .rpc('release_comment_github_issue_v2', {
      p_comment_id: commentId,
      p_project_key: projectKey,
      p_lease_token: leaseToken,
    } as never)

  if (error) throw new Error(error.message)
  return data === true
}

export async function markCommentGithubIssueUncertain(
  projectKey: string,
  commentId: string,
  leaseToken: string,
) {
  const { data, error } = await getSupabase()
    .rpc('mark_comment_github_issue_uncertain', {
      p_comment_id: commentId,
      p_project_key: projectKey,
      p_lease_token: leaseToken,
    } as never)

  if (error) throw new Error(error.message)
  return data === true
}

export async function resetCommentGithubIssueAttempt(
  projectKey: string,
  commentId: string,
  leaseToken: string,
) {
  const { data, error } = await getSupabase()
    .rpc('reset_comment_github_issue_attempt', {
      p_comment_id: commentId,
      p_project_key: projectKey,
      p_lease_token: leaseToken,
    } as never)

  if (error) throw new Error(error.message)
  return data === true
}

export async function listAcceptedCommentsForPage(projectKey: string, pageUrl: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('comments')
    .select(COMMENT_COLUMNS)
    .eq('project_id', projectKey)
    .eq('url', pageUrl)
    .eq('status', 'approved')
    .order('created_at', { ascending: false })

  if (error) throw new Error(error.message)
  return Promise.all((data || []).map((row) => mapProjectCommentWithPrivateImage(supabase, row as CommentRow, false)))
}

export async function listAcceptedCommentsByIds(projectKey: string, commentIds: string[]) {
  if (commentIds.length === 0) return []

  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('comments')
    .select(COMMENT_COLUMNS)
    .eq('project_id', projectKey)
    .eq('status', 'approved')
    .in('id', commentIds)
    .order('created_at', { ascending: false })

  if (error) throw new Error(error.message)
  return Promise.all((data || []).map((row) => mapProjectCommentWithPrivateImage(supabase, row as CommentRow, false)))
}

export async function deleteCommentsForProject(projectKey: string) {
  const supabase = getSupabase()
  const { error } = await supabase
    .from('comments')
    .delete()
    .eq('project_id', projectKey)

  if (error) throw new Error(error.message)
}

/**
 * Delete a single anonymous comment scoped by project. The projectKey acts as a soft
 * authorization boundary — same security model as `createPublicComment`: a
 * caller who knows the project key can mutate within that project.
 *
 * Returns `true` if a row was deleted, `false` if no matching row existed.
 */
export async function deleteCommentById(commentId: string, projectKey: string): Promise<boolean> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .rpc('mutate_public_comment', { p_project: projectKey, p_comment: commentId, p_delete: true })
    .select('id')

  if (error) throw new Error(error.message)
  return Array.isArray(data) && data.length > 0
}

export async function getComment(commentId: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('comments')
    .select(COMMENT_COLUMNS)
    .eq('id', commentId)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapComment(data as CommentRow) : null
}

export async function updateReviewStatus(
  projectKey: string,
  commentId: string,
  reviewStatus: ReviewStatus,
) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .rpc('update_comment_review_status', {
      p_comment_id: commentId,
      p_project_key: projectKey,
      p_status: toLegacyStatus(reviewStatus),
    } as never)
    .select(COMMENT_COLUMNS)
    .single()

  if (error) throw new Error(error.message)
  return mapComment(data as CommentRow)
}

export async function acceptCommentIfOpen(projectKey: string, commentId: string, actorUserId: string) {
  const { data, error } = await getSupabase().rpc('accept_actor_comment_if_open', {
    p_project: projectKey, p_actor: actorUserId, p_comment: commentId,
  } as never).select(COMMENT_COLUMNS).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapComment(data as CommentRow) : null
}

export async function updateImplementationStatus(commentId: string, patch: {
  implementationStatus?: ImplementationStatus
  claimedByAgentId?: string | null
}) {
  const supabase = getSupabase()
  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  }

  if (patch.implementationStatus) updates.implementation_status = patch.implementationStatus
  if (patch.claimedByAgentId !== undefined) updates.claimed_by_agent_id = patch.claimedByAgentId

  const { data, error } = await supabase
    .from('comments')
    .update(updates)
    .eq('id', commentId)
    .select(COMMENT_COLUMNS)
    .single()

  if (error) throw new Error(error.message)
  return mapComment(data as CommentRow)
}

// Human mutations check current capability under the database privacy fence.
export async function mutateProjectFeedback(projectKey: string, actorUserId: string, commentId: string, patch: {
  expectedUpdatedAt?: string
  reviewStatus?: ReviewStatus
  implementationStatus?: ImplementationStatus
  claimedByAgentId?: string | null
  visibility?: CommentVisibility
}) {
  const changes: Record<string, unknown> = {}
  if (patch.expectedUpdatedAt !== undefined) changes.expected_updated_at = patch.expectedUpdatedAt
  if (patch.reviewStatus !== undefined) changes.status = toLegacyStatus(patch.reviewStatus)
  if (patch.implementationStatus !== undefined) changes.implementation_status = patch.implementationStatus
  if (patch.claimedByAgentId !== undefined) changes.claimed_by_agent_id = patch.claimedByAgentId
  if (patch.visibility !== undefined) changes.visibility = patch.visibility
  const { data, error } = await getSupabase().rpc('mutate_actor_feedback', {
    p_project: projectKey, p_actor: actorUserId, p_comment: commentId, p_patch: changes,
  } as never).select(COMMENT_COLUMNS).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapComment(data as CommentRow) : null
}

export type AgentFeedbackOperationOutcome =
  | 'applied'
  | 'duplicate'
  | 'not_found'
  | 'claimed_conflict'
  | 'reviewer_owned'

export async function applyAgentFeedbackOperation(input: {
  shareId: string
  tokenHash: string
  commentId: string
  agentId: string
  idempotencyKey: string
  operation: string
  eventType: string
  payload: Record<string, unknown>
  implementationStatus?: ImplementationStatus
}) {
  type OperationRow = {
    outcome: AgentFeedbackOperationOutcome
    event_id: number | null
    comment_row: CommentRow | null
  }
  const { data, error } = await getSupabase()
    .rpc('apply_agent_feedback_operation', {
      p_share_id: input.shareId,
      p_token_hash: input.tokenHash,
      p_comment_id: input.commentId,
      p_agent_id: input.agentId,
      p_idempotency_key: input.idempotencyKey,
      p_operation: input.operation,
      p_event_type: input.eventType,
      p_payload: input.payload,
      p_implementation_status: input.implementationStatus ?? null,
    } as never)
    .single()

  if (error) throw new Error(error.message)
  const row = data as OperationRow
  return {
    outcome: row.outcome,
    feedbackEventId: row.event_id,
    comment: row.comment_row ? mapComment(row.comment_row) : null,
  }
}

export async function updateCommentVisibility(
  projectKey: string,
  commentId: string,
  visibility: CommentVisibility,
) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('comments')
    .update({ visibility, updated_at: new Date().toISOString() })
    .eq('id', commentId)
    .eq('project_id', projectKey)
    .select(COMMENT_COLUMNS)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapComment(data as CommentRow) : null
}

export async function createShare(input: {
  projectKey: string
  scopeType: 'page' | 'selection' | 'project'
  scopePageUrl: string | null
  slug: string
  accessTokenHash: string
  accessTokenCiphertext: string
  createdBy: string
  expiresAt: string
}, authorization: { actorUserId: string; commentIds: string[] }) {
  const supabase = getSupabase()
  const values = {
    project_id: input.projectKey, scope_type: input.scopeType, scope_page_url: input.scopePageUrl,
    slug: input.slug, access_token_hash: input.accessTokenHash, access_token_ciphertext: input.accessTokenCiphertext,
    created_by: input.createdBy, expires_at: input.expiresAt,
  }
  const { data, error } = await supabase.rpc('create_actor_share', { p_project: input.projectKey, p_actor: authorization.actorUserId, p_share: values, p_comments: authorization.commentIds } as never)
    .select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at')
    .single()

  if (error) throw new Error(error.message)
  return mapShare(data as ShareRow)
}

export async function createWidgetAgentShare(input: {
  projectKey: string
  actorUserId: string
  pageUrl: string
  idempotencyKey: string
  requestHash: string
  allowedPriceIds: string[]
  commentIds: string[]
  slug: string
  accessTokenHash: string
  accessTokenCiphertext: string
  expiresAt: string
}) {
  const share = {
    slug: input.slug,
    access_token_hash: input.accessTokenHash,
    access_token_ciphertext: input.accessTokenCiphertext,
    expires_at: input.expiresAt,
  }
  const { data, error } = await getServiceSupabase().rpc('create_widget_agent_share', {
    p_project: input.projectKey,
    p_actor: input.actorUserId,
    p_page_url: input.pageUrl,
    p_idempotency_key: input.idempotencyKey,
    p_request_hash: input.requestHash,
    p_allowed_prices: input.allowedPriceIds,
    p_share: share,
    p_comments: input.commentIds,
  } as never).select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at').single()

  if (error) throw new Error(error.message)
  return mapShare(data as ShareRow)
}

export async function listWidgetAgentFeedback(projectKey: string, actorUserId: string, pageUrl: string) {
  const { data, error } = await getServiceSupabase().rpc('read_widget_agent_feedback', {
    p_project: projectKey,
    p_actor: actorUserId,
    p_page_url: pageUrl,
  } as never).select(COMMENT_COLUMNS)
  if (error) throw new Error(error.message)
  return ((data as unknown as CommentRow[] | null) || []).map(mapComment)
}

export async function mutateWidgetFeedbackBatch(input: {
  projectKey: string
  actorUserId: string
  pageUrl: string
  commentIds: string[]
  action: 'accept' | 'reject' | 'resolve'
}) {
  const { data, error } = await getServiceSupabase().rpc('mutate_widget_feedback_batch', {
    p_project: input.projectKey,
    p_actor: input.actorUserId,
    p_page_url: input.pageUrl,
    p_comments: input.commentIds,
    p_action: input.action,
  } as never).select(COMMENT_COLUMNS)
  if (error) throw new Error(error.message)
  return ((data as unknown as CommentRow[] | null) || []).map(mapComment)
}

// Automatic project credentials remain unusable while the project is private.
// Reviewer-created shares always use createShare with an authenticated actor.
export async function createSystemShare(input: {
  projectKey: string; slug: string; accessTokenHash: string; accessTokenCiphertext: string; expiresAt: string
}) {
  const { data, error } = await getSupabase().from('feedback_shares').insert({
    project_id: input.projectKey, scope_type: 'project', scope_page_url: null,
    slug: input.slug, access_token_hash: input.accessTokenHash,
    access_token_ciphertext: input.accessTokenCiphertext, created_by: 'system', expires_at: input.expiresAt,
  } as never).select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at').single()
  if (error) throw new Error(error.message)
  return mapShare(data as ShareRow)
}

export async function addShareItems(shareId: string, commentIds: string[]) {
  if (commentIds.length === 0) return
  const supabase = getSupabase()
  const rows = commentIds.map((commentId) => ({
    share_id: shareId,
    comment_id: commentId,
  }))

  const { error } = await supabase
    .from('feedback_share_items')
    .insert(rows as never)

  if (error) throw new Error(error.message)
}

export async function getShareById(shareId: string, actorUserId: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase.rpc('read_actor_share', { p_share: shareId, p_actor: actorUserId } as never)
    .select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at')
    .eq('id', shareId)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapShare(data as ShareRow) : null
}

export async function getShareBySlug(slug: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('feedback_shares')
    .select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at')
    .eq('slug', slug)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapShare(data as ShareRow) : null
}

export async function listShareCommentIds(shareId: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('feedback_share_items')
    .select('comment_id')
    .eq('share_id', shareId)

  if (error) throw new Error(error.message)
  return (data || []).map((row) => String((row as { comment_id: string }).comment_id))
}

export async function shareContainsComment(
  share: { id: string; projectId: string; scopeType: 'page' | 'selection' | 'project' },
  commentId: string,
) {
  if (share.scopeType === 'project') {
    const comment = await getComment(commentId)
    if (!comment) return false
    if (comment.projectId !== share.projectId) return false
    return comment.reviewStatus === 'accepted'
  }

  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('feedback_share_items')
    .select('comment_id')
    .eq('share_id', share.id)
    .eq('comment_id', commentId)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return Boolean(data)
}

export async function listCommentsForShare(share: {
  id: string
  projectId: string
  scopeType: 'page' | 'selection' | 'project'
  scopePageUrl: string | null
}, tokenHash: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase.rpc('read_share_feedback', { p_share: share.id, p_token_hash: tokenHash } as never)
    .select(COMMENT_COLUMNS).order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return Promise.all(((data as CommentRow[] | null) || []).map(row => mapProjectCommentWithPrivateImage(supabase, row, false)))
}

export async function listAcceptedCommentsForProject(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('comments')
    .select(COMMENT_COLUMNS)
    .eq('project_id', projectKey)
    .eq('status', 'approved')
    .order('created_at', { ascending: false })

  if (error) throw new Error(error.message)
  return Promise.all((data || []).map((row) => mapProjectCommentWithPrivateImage(supabase, row as CommentRow, false)))
}

/**
 * Replace a share's access token credentials in place. Used to self-heal
 * legacy rows whose ciphertext no longer authenticates under the current
 * SHARE_TOKEN_SECRET — the row survives, the token is reissued.
 */
export async function rotateShareToken(shareId: string, expected: {
  accessTokenHash: string
  accessTokenCiphertext: string
}, input: {
  accessTokenHash: string
  accessTokenCiphertext: string
}, actorUserId?: string) {
  const supabase = getSupabase()
  const { data, error } = await (actorUserId
    ? supabase.rpc('rotate_actor_share', { p_share: shareId, p_actor: actorUserId, p_expected_hash: expected.accessTokenHash, p_expected_cipher: expected.accessTokenCiphertext, p_hash: input.accessTokenHash, p_cipher: input.accessTokenCiphertext } as never)
    : supabase
    .from('feedback_shares')
    .update({
      access_token_hash: input.accessTokenHash,
      access_token_ciphertext: input.accessTokenCiphertext,
    } as never)
    .eq('id', shareId)
    .eq('access_token_hash', expected.accessTokenHash)
    .eq('access_token_ciphertext', expected.accessTokenCiphertext))
    .select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at')
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapShare(data as ShareRow) : null
}

export async function getProjectShare(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('feedback_shares')
    .select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at')
    .eq('project_id', projectKey)
    .eq('scope_type', 'project')
    .is('revoked_at', null)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapShare(data as ShareRow) : null
}

export async function createFeedbackEvent(input: {
  shareId: string
  commentId?: string | null
  actorType: string
  actorId: string
  eventType: string
  payload?: Record<string, unknown>
}) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('feedback_events')
    .insert([{
      share_id: input.shareId,
      comment_id: input.commentId || null,
      actor_type: input.actorType,
      actor_id: input.actorId,
      event_type: input.eventType,
      payload: input.payload || {},
    }] as never)
    .select('id, share_id, comment_id, actor_type, actor_id, event_type, payload, created_at')
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapEvent(data as EventRow) : null
}

export async function listFeedbackEvents(shareId: string, after: number, limit: number, tokenHash: string) {
  const { data, error } = await getSupabase().rpc('read_agent_events', {
    p_share: shareId, p_token_hash: tokenHash, p_after: after, p_limit: limit,
  } as never).select('id, share_id, comment_id, actor_type, actor_id, event_type, payload, created_at')
  if (error) throw new Error(error.message)
  return ((data as EventRow[] | null) || []).map((row) => mapEvent(row))
}

/** Returns 0, or the seconds to wait when the share is at its update limit. */
export async function writeAgentPresence(shareId: string, tokenHash: string, agentId: string, status: string, summary: string | null) {
  const { error } = await getSupabase().rpc('write_agent_presence', {
    p_share: shareId, p_token_hash: tokenHash, p_agent: agentId, p_status: status, p_summary: summary,
  } as never)
  if (error?.message === 'rate_limited') return Number(error.details) || 60
  if (error) throw new Error(error.message)
  return 0
}

export async function getLatestShareRevision(shareId: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('feedback_events')
    .select('id')
    .eq('share_id', shareId)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? Number((data as { id: number }).id) : 0
}

export async function findActiveSharesForComment(commentId: string) {
  const supabase = getSupabase()
  const { data: items, error: itemsError } = await supabase
    .from('feedback_share_items')
    .select('share_id')
    .eq('comment_id', commentId)

  if (itemsError) throw new Error(itemsError.message)
  const shareIds = (items || []).map((row) => String((row as { share_id: string }).share_id))
  if (shareIds.length === 0) return []

  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('feedback_shares')
    .select('id, project_id, scope_type, scope_page_url, slug, access_token_hash, access_token_ciphertext, created_by, expires_at, revoked_at, created_at')
    .in('id', shareIds)
    .is('revoked_at', null)
    .gt('expires_at', now)

  if (error) throw new Error(error.message)
  return (data || []).map((row) => mapShare(row as ShareRow))
}

export async function getPresence(shareId: string, agentId: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('agent_presence')
    .select('share_id, agent_id, status, summary, last_seen_at')
    .eq('share_id', shareId)
    .eq('agent_id', agentId)
    .maybeSingle()

  if (error) throw new Error(error.message)
  return data ? mapPresence(data as PresenceRow) : null
}

export async function upsertPresence(shareId: string, agentId: string, status: string, summary: string | null) {
  const supabase = getSupabase()
  const payload = {
    share_id: shareId,
    agent_id: agentId,
    status,
    summary,
    last_seen_at: new Date().toISOString(),
  }

  const { error } = await supabase
    .from('agent_presence')
    .upsert([payload] as never, { onConflict: 'share_id,agent_id' })

  if (error) throw new Error(error.message)

  return payload
}

export async function listLivePresence(shareId: string, cutoffIso: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('agent_presence')
    .select('share_id, agent_id, status, summary, last_seen_at')
    .eq('share_id', shareId)
    .gt('last_seen_at', cutoffIso)
    .order('last_seen_at', { ascending: false })
    .order('agent_id')
    .limit(50)

  if (error) throw new Error(error.message)
  return (data || []).map((row) => mapPresence(row as PresenceRow))
}

export async function getOperationKey(shareId: string, agentId: string, idempotencyKey: string, tokenHash: string) {
  const { data, error } = await getSupabase().rpc('read_agent_operation_key', {
    p_share: shareId, p_token_hash: tokenHash, p_agent: agentId, p_key: idempotencyKey,
  } as never).select('share_id, agent_id, idempotency_key, feedback_event_id, created_at').maybeSingle()
  if (error) throw new Error(error.message)
  return data as { share_id: string, agent_id: string, idempotency_key: string, feedback_event_id: number | null, created_at: string } | null
}

export async function saveOperationKey(shareId: string, agentId: string, idempotencyKey: string, feedbackEventId: number | null) {
  const supabase = getSupabase()
  const { error } = await supabase
    .from('feedback_operation_keys')
    .insert([{
      share_id: shareId,
      agent_id: agentId,
      idempotency_key: idempotencyKey,
      feedback_event_id: feedbackEventId,
    }] as never)

  if (error) throw new Error(error.message)
}

export type NotificationKind = 'invite.received' | 'invite.accepted' | 'invite.declined' | 'comment.activity' | 'project.access_requested'

type NotificationRow = {
  id: string
  user_id: string
  kind: NotificationKind
  payload: Record<string, unknown>
  read_at: string | null
  created_at: string
}

function mapNotification(row: NotificationRow) {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    payload: row.payload || {},
    readAt: row.read_at,
    createdAt: row.created_at,
  }
}

// Notifications has a `notifications_select_own` policy (the dashboard
// subscribes to its own rows over realtime with the authenticated key), so the
// backend — which holds no user JWT — must use the service-role client to read
// or write across users. These helpers enforce the user_id scope themselves.
export async function createNotification(input: {
  userId: string
  kind: NotificationKind
  payload?: Record<string, unknown>
}) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('notifications')
    .insert([{ user_id: input.userId, kind: input.kind, payload: input.payload ?? {} }] as never)
    .select('id, user_id, kind, payload, read_at, created_at')
    .single()
  if (error) throw new Error(error.message)
  return mapNotification(data as NotificationRow)
}

export async function createOrIncrementCommentActivityNotification(input: {
  userId: string
  projectKey: string
  projectName: string
  commentId: string
  authorName?: string | null
  pageUrl: string
}) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .rpc('create_or_increment_comment_activity_notification', {
      p_user_id: input.userId,
      p_project_key: input.projectKey,
      p_project_name: input.projectName,
      p_comment_id: input.commentId,
      p_author_name: input.authorName ?? null,
      p_page_url: input.pageUrl,
    })
    .maybeSingle()

  if (error) throw new Error(error.message)
  // The database adds nothing for people who can't see the comment.
  return data ? mapNotification(data as NotificationRow) : null
}

export async function notifyProjectMembersOfCommentActivity(input: {
  projectKey: string
  projectName: string
  commentId: string
  authorName?: string | null
  pageUrl: string
}) {
  const memberIds = await listProjectMemberIds(input.projectKey)
  await Promise.all(memberIds.map((userId) =>
    createOrIncrementCommentActivityNotification({
      userId,
      projectKey: input.projectKey,
      projectName: input.projectName,
      commentId: input.commentId,
      authorName: input.authorName ?? null,
      pageUrl: input.pageUrl,
    }),
  ))
}

export async function removeGuestCommentActivityNotifications(projectKey: string, commentId: string) {
  const supabase = getSupabase()
  const { data: guests, error: memberError } = await supabase
    .from('project_members')
    .select('user_id')
    .eq('project_key', projectKey)
    .eq('role', 'guest')
  if (memberError) throw new Error(memberError.message)
  const guestIds = (guests ?? []).map((row) => String((row as { user_id: string }).user_id))
  if (guestIds.length === 0) return

  const { error } = await supabase
    .from('notifications')
    .delete()
    .in('user_id', guestIds)
    .eq('kind', 'comment.activity')
    .eq('payload->>projectKey', projectKey)
    .eq('payload->>latestCommentId', commentId)
  if (error) throw new Error(error.message)
}

export async function listNotificationsForUser(
  userId: string,
  opts: { unreadOnly?: boolean; limit?: number } = {},
) {
  const supabase = getSupabase()
  let query = supabase
    .from('notifications')
    .select('id, user_id, kind, payload, read_at, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(opts.limit ?? 50)
  if (opts.unreadOnly) query = query.is('read_at', null)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  const notifications = await Promise.all((data || []).map(async (row) => {
    const notification = mapNotification(row as NotificationRow)
    if (notification.kind === 'comment.activity') {
      const membership = await getProjectMember(userId, String(notification.payload.projectKey))
      if (!membership || membership.feedbackAllowed === false) return null
    }
    return notification
  }))
  return notifications.filter((notification): notification is NonNullable<typeof notification> => notification !== null)
}

export async function markNotificationRead(notificationId: string, userId: string): Promise<boolean> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('id', notificationId)
    .eq('user_id', userId)
    .is('read_at', null)
    .select('id')
  if (error) throw new Error(error.message)
  return Array.isArray(data) && data.length > 0
}

export async function markAllNotificationsRead(userId: string) {
  const supabase = getSupabase()
  const { error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', userId)
    .is('read_at', null)
  if (error) throw new Error(error.message)
}

type InviteRow = {
  project_key: string
  email: string
  role: StoredProjectRole
  invited_by: string
  created_at: string
  expires_at: string
}

const INVITE_COLUMNS = 'project_key, email, role, invited_by, created_at, expires_at'

function mapInvite(row: InviteRow) {
  return {
    projectKey: row.project_key,
    email: row.email,
    role: row.role,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

/** Counts one use of the key. Returns 0, or the seconds to wait when it is at its limit. */
async function reserveWindow(key: string, limit: number, window: string): Promise<number> {
  const { data, error } = await getSupabase().rpc('mcp_reserve_window', { p_key: key, p_limit: limit, p_window: window })
  if (error || typeof data !== 'number') throw new Error(error?.message ?? 'invalid_limiter_reply')
  return data
}

/** Counts one invite for the sender, then the project. Returns 0, or the seconds to wait when either is at its limit. */
export async function reserveInvite(userId: string, projectKey: string): Promise<number> {
  for (const key of [`invite-user:${userId}`, `invite-project:${projectKey}`]) {
    const wait = await reserveWindow(key, 20, '10 minutes')
    if (wait) return wait
  }
  return 0
}

/** Counts one role change email for this member of this project. Returns 0, or the seconds to wait at the limit. */
export async function reserveRoleChangeEmail(projectKey: string, userId: string): Promise<number> {
  // Trying all four roles and undoing it takes five changes, so ten an hour leaves room for that twice.
  return reserveWindow(`role-email:${projectKey}:${userId}`, 10, '1 hour')
}

/** Creates an invite, replacing one that has expired. A valid one fails with `already_invited`. */
export async function createInvite(input: {
  projectKey: string
  email: string
  role: StoredProjectRole
  invitedBy: string
}) {
  const supabase = getSupabase()
  const email = input.email.toLowerCase().trim()
  // Postgres reads 'now' with its own clock, and checks the row again if it had to wait for another change.
  const { error: expiredError } = await supabase
    .from('project_invites')
    .delete()
    .eq('project_key', input.projectKey)
    .eq('email', email)
    .lte('expires_at', 'now')
  if (expiredError) throw new Error(expiredError.message)
  const { data, error } = await supabase
    .from('project_invites')
    .insert([{
      project_key: input.projectKey,
      email,
      role: input.role,
      invited_by: input.invitedBy,
    }] as never)
    .select(INVITE_COLUMNS)
    .single()
  if (error) {
    if (error.code === '23505') throw new Error('already_invited')
    if (error.message.includes('agent_seat_limit_reached')) throw new Error('agent_seat_limit_reached')
    throw new Error(error.message)
  }
  return mapInvite(data as InviteRow)
}

export async function listInvitesForEmail(email: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_invites')
    .select(INVITE_COLUMNS)
    .eq('email', email.toLowerCase().trim())
    .gt('expires_at', 'now')
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return (data || []).map((row) => mapInvite(row as InviteRow))
}

export async function listProjectInvites(projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_invites')
    .select(INVITE_COLUMNS)
    .eq('project_key', projectKey)
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return (data || []).map((row) => mapInvite(row as InviteRow))
}

/**
 * Cancel a pending invite. Returns false when no invite matched so the caller
 * can map that to a 404.
 */
export async function deleteProjectInvite(projectKey: string, email: string): Promise<boolean> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_invites')
    .delete()
    .eq('project_key', projectKey)
    .eq('email', email.toLowerCase().trim())
    .select('email')
  if (error) throw new Error(error.message)
  return Array.isArray(data) && data.length > 0
}

async function claimInvite(email: string, projectKey: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('project_invites')
    .delete()
    .eq('email', email.toLowerCase().trim())
    .eq('project_key', projectKey)
    .select(INVITE_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? mapInvite(data as InviteRow) : null
}

/**
 * Convert a pending invitation into membership in one database transaction.
 * The RPC checks the recipient's confirmed email and the inviter's current
 * admin role before moving the reservation into membership.
 */
export async function acceptInvite(userId: string, email: string, projectKey: string): Promise<string | null> {
  const { data, error } = await getSupabase().rpc('accept_project_invite_with_seat', {
    p_user: userId,
    p_email: email.toLowerCase().trim(),
    p_project: projectKey,
  } as never)
  if (error) {
    if (error.message.includes('agent_seat_limit_reached')) throw new Error('agent_seat_limit_reached')
    if (error.message.includes('not_found')) throw new Error('not_found')
    throw new Error(error.message)
  }
  return typeof data === 'string' ? data : null
}

export async function declineInvite(email: string, projectKey: string): Promise<string> {
  const invite = await claimInvite(email, projectKey)
  if (!invite) throw new Error('not_found')
  return invite.invitedBy
}

/**
 * Look up the auth.users id for an email. Uses the secret-key admin API if
 * a SUPABASE_SECRET_KEY is configured; otherwise returns null. The null
 * fallback is intentional — the invite still gets created, just no realtime
 * notif fires for the invitee (they'll see it on next login via GET /invites).
 */
export async function findUserIdByEmail(email: string): Promise<string | null> {
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secretKey) return null
  const url = process.env.SUPABASE_URL
  if (!url) return null
  try {
    const res = await fetch(`${url}/auth/v1/admin/users?email=${encodeURIComponent(email)}`, {
      headers: getPrivilegedHeaders(secretKey),
    })
    if (!res.ok) return null
    const body = (await res.json()) as { users?: Array<{ id?: string; email?: string }> }
    const users = Array.isArray(body.users) ? body.users : []
    const match = users.find((u) => u.email?.toLowerCase() === email.toLowerCase())
    return match?.id ?? null
  } catch {
    return null
  }
}

export async function beginTrackerDispatch(projectKey: string, commentId: string, actorUserId: string, leaseToken: string, workId: string | null) {
  const { data, error } = await getSupabase().rpc('begin_actor_tracker_dispatch', {
    p_project: projectKey, p_actor: actorUserId, p_comment: commentId, p_lease: leaseToken, p_work: workId,
  } as never)
  if (error) throw new Error(error.message)
  return data === true
}

export async function resolveTrackerDispatch(projectKey: string, actorUserId: string, commentId: string, provider: 'github' | 'linear' | 'jira') {
  const { data, error } = await getSupabase().rpc('resolve_actor_tracker_dispatch', {
    p_project: projectKey, p_actor: actorUserId, p_comment: commentId, p_provider: provider,
  } as never)
  if (error) throw new Error(error.message)
  return data === true
}

export async function acknowledgeTrackerDispatchStopped(projectKey: string, commentId: string, leaseToken: string, workId: string | null) {
  const { error } = await getSupabase().rpc('acknowledge_tracker_dispatch_stopped', {
    p_project: projectKey, p_comment: commentId, p_lease: leaseToken, p_work: workId,
  } as never)
  if (error) throw new Error(error.message)
}
