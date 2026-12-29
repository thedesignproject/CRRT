import { responseError } from './lib/response-error'
import { formatStorybookPairingCommand, INVALID_STORYBOOK_PAIRING } from './lib/storybook-command'
export interface Project {
  publicKey: string
  slug: string
  name: string
  widgetPrivate?: boolean
  feedbackAccess?: 'team' | 'admins'
  allowedOrigins: string[]
  createdAt: string
  updatedAt: string
  role?: ProjectMemberRole
  capabilities?: ProjectCapability[]
  /** Open feedback, and whether an agent is working there now. */
  openCount?: number
  agentLive?: boolean
}

export type ProjectCapability = 'feedback:read' | 'feedback:create' | 'feedback:manage' | 'agent:operate' | 'integrations:send' | 'project:manage'

export type CommentTargetType = 'element_point' | 'text_range'

// Mirrors the widget's TextRangeAnchor (the dashboard cannot import from src/)
export interface TextRangeAnchorRecord {
  kind: 'text_range'
  selectedText: string
  normalizedText: string
  prefix: string
  suffix: string
  containerSelector: string
  startOffset: number
  endOffset: number
  rangeClientRects?: Array<{ left: number; top: number; width: number; height: number }>
  createdFromUrl: string
  createdAtViewport?: { width: number; height: number; scrollX: number; scrollY: number }
}

export type CommentAnchorRecord = TextRangeAnchorRecord | { elementX: number; elementY: number }

export interface CommentRecord {
  id: string
  projectId: string
  pageUrl: string | null
  selector: string | null
  x: number | null
  y: number | null
  body: string
  visibility?: 'shared' | 'internal'
  reviewStatus: 'open' | 'accepted' | 'rejected'
  implementationStatus: 'unassigned' | 'claimed' | 'in_progress' | 'blocked' | 'ready_for_testing' | 'done'
  claimedByAgentId: string | null
  imageUrl: string | null
  authorName: string | null
  targetType?: CommentTargetType
  anchor?: CommentAnchorRecord | null
  githubIssue?: GitHubIssueRecord | null
  externalWork?: ExternalWorkRecord[]
  createdAt: string
  updatedAt: string
}

export interface GitHubIssueRecord {
  issueNumber: number
  issueUrl: string
  createdAt: string
}

export interface GitHubIssueCreationResponse extends GitHubIssueRecord {
  created: boolean
}

export type ExternalWorkProvider = 'github' | 'linear' | 'jira'

export interface ExternalWorkRecord {
  provider: ExternalWorkProvider
  externalId: string
  externalKey: string
  externalUrl: string
  lifecycleStatus: 'active' | 'closing' | 'closed' | 'failed' | 'blocked'
  syncAction?: 'retry' | 'reconnect' | 'check_permissions' | 'check_issue' | 'configure_workflow' | null
  closedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ExternalWorkDraft {
  provider: ExternalWorkProvider
  connected: boolean
  /** Set when GitHub says the app installation is gone; connected is then false. */
  reason?: 'installation_revoked'
  destination: string | null
  /** Linear and Jira only. Sent back with the issue, so it cannot go to a destination that was not shown. */
  connection?: string
  existing: (GitHubIssueRecord & { externalUrl?: string }) | { externalId: string; externalKey: string; externalUrl: string; createdAt: string } | null
  draft: { title: string; body: string }
}

export interface ProjectTrackerIntegration {
  provider: 'linear' | 'jira'
  connected: boolean
  workspace?: string
  selectedDestinationId?: string | null
  destinations: Array<{ id: string; name: string }>
  reauthorizationRequired?: boolean
}

export type StorybookIntegrationState =
  | 'not_connected'
  | 'waiting'
  | 'connected'
  | 'upgrade_required'
  | 'expired'

export interface StorybookIntegration {
  state: StorybookIntegrationState
  command?: string
  expiresAt?: string
  connectionId?: string
  storybookUrl?: string
  connectedAt?: string
  lastSeenAt?: string
  message?: string
}

interface StorybookConnectionRecord {
  id: string
  project_key: string
  created_by: string
  expires_at: string
  claimed_at: string | null
  revoked_at: string | null
}

interface StorybookConnectionsResponse {
  connections: StorybookConnectionRecord[]
}

interface StorybookPairingResponse {
  code: string
  expiresAt: string
  connectionId: string
}

export type BillingPlanKey = 'pro' | 'studio'
export type BillingLifecycle = 'none' | 'checkout_pending' | 'trialing' | 'active' | 'past_due_grace' | 'read_only'

export interface BillingPlan {
  key: 'community' | BillingPlanKey
  name: string
  hosting: 'self-hosted' | 'cloud'
  monthlyPriceUsd: number
  trialDays: number
  limits: {
    projects: number | null
    internalUsers: number | null
    commentsPerMonth: number | null
    auditsPerMonth: number | null
    guests: null
  }
}

export interface BillingUsageItem {
  used: number
  limit: number | null
  resetAt: string | null
}

export interface BillingSummary {
  enabled: boolean
  /** Why the account has Cloud Pro without Stripe; null when it pays normally. */
  includedPro?: 'early_access' | 'appsumo' | null
  /** A Stripe subscription is active or trialing (it may be set to cancel). */
  paidSubscriptionActive?: boolean
  testMode?: boolean
  deployment?: 'cloud' | 'self-hosted'
  plan?: BillingPlanKey | 'community' | null
  scheduledPlan?: BillingPlanKey | null
  scheduledPlanAt?: string | null
  lifecycle?: BillingLifecycle
  status?: BillingLifecycle
  trialEndsAt?: string | null
  trialUsed?: boolean
  currentPeriodEnd?: string | null
  periodEnd?: string | null
  graceEndsAt?: string | null
  cancelAtPeriodEnd?: boolean
  canManageSubscription?: boolean
  canManage?: boolean
  allowed?: { manageBilling: boolean }
  actions?: { checkoutState: boolean; changePlan: boolean }
  checkoutPlan?: BillingPlanKey
  billingCycle?: 'monthly' | 'yearly'
  plans?: BillingPlan[]
  planPrices?: Record<BillingPlanKey, { amount: string; interval: 'month' | 'year' }>
  usage?: {
    projects: BillingUsageItem
    internalUsers: BillingUsageItem
    comments: BillingUsageItem
    productAudits: BillingUsageItem
  }
}

export type BillingAction = 'checkout' | 'checkout_state' | 'change_plan' | 'portal'
export type BillingActionResult =
  | { url: string }
  | { status: 'active' | 'updated' | 'pending' | 'scheduled'; plan: BillingPlanKey; effectiveAt?: string }

export interface ExtensionCommentRecord {
  id: string
  projectId: string | null
  pageUrl: string
  pageHostname: string
  x: number
  y: number
  selector: string
  body: string
  screenshotUrl: string | null
  authorName: string | null
  createdAt: string
  updatedAt: string
  targetType?: CommentTargetType
  anchor?: CommentAnchorRecord | null
}

export interface ExtensionCommentsPage {
  items: ExtensionCommentRecord[]
  page: number
  limit: number
  total: number
}

export type ExtensionCommentBulkSelection =
  | { mode: 'ids'; ids: string[] }
  | { mode: 'all'; excludedIds: string[] }

export type InboxUndoItem = {id:string;updatedAt:string}
export interface ExtensionCommentBulkResult {
  undoItems?: InboxUndoItem[]
  processedIds: string[]
  skipped: Array<{ id: string; reason: 'not_in_inbox' | 'concurrent_change' | 'storage_delete_failed' | 'mutation_failed' | 'access_changed' }>
  selectedTotal: number
}

export interface ProjectSessionResponse {
  projectKey: string
  projectName: string
  doc: { slug: string; token: string; docUrl: string; promptUrl: string }
}

export interface SharePromptResponse {
  slug: string
  target: string
  prompt: string
  docUrl: string
}

export interface ShareCreationResponse {
  shareId: string
  slug: string
  token: string
  tokenUrl: string
  expiresAt: string
  commentCount: number
}

export interface ShareState {
  share: {
    id: string
    slug: string
    scopeType: 'page' | 'selection'
    scopePageUrl: string | null
    expiresAt: string
    revision: number
  }
  project: {
    publicKey: string
    slug: string
    name: string
    repoUrl: string | null
    localPath: string | null
    defaultBranch: string
    installCommand: string
    devCommand: string | null
    testCommand: string | null
    buildCommand: string | null
    agentInstructions: string | null
  }
  comments: CommentRecord[]
  presence: Array<{
    agentId: string
    status: string
    summary: string | null
    lastSeenAt: string
  }>
  capabilities: {
    presence: boolean
    ops: boolean
  }
}

export interface ShareEventsResponse {
  events: Array<{
    id: number
    shareId: string
    commentId: string | null
    actorType: string
    actorId: string
    eventType: string
    payload: Record<string, unknown>
    createdAt: string
  }>
  nextCursor: number
}

function authHeaders(accessToken?: string) {
  const headers: Record<string, string> = {}
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`
  }
  return headers
}

export interface ExtensionAuthHandoffRequest {
  state: string
  codeChallenge: string
  redirectUri: string
}

export function createExtensionAuthHandoff(
  apiBase: string,
  accessToken: string,
  input: ExtensionAuthHandoffRequest,
) {
  return requestJson<{ redirectUrl: string }>(`${apiBase.replace(/\/$/, '')}/v1/extension/auth/handoff`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify(input),
  })
}

type LegacyBillingSummary = {
  actions?: { checkoutState: boolean; changePlan: boolean }
  checkoutPlan?: BillingPlanKey
  billingCycle?: 'monthly' | 'yearly'
  enabled: boolean
  testMode?: boolean
  canManage?: boolean
  cancelAtPeriodEnd?: boolean
  periodEnd?: string | null
  plans?: Array<{ id: BillingPlanKey; name: string; monthlyUsd: number; projects: number; internal_users: number; comments: number; product_audits: number; amount: string; interval: 'month' | 'year' }>
  entitlements?: {
    includedPro?: 'early_access' | 'appsumo' | null
    plan: BillingPlanKey | null
    status: string
    trialUsed?: boolean
    resetAt: string | null
    usage: { projects: number; internal_users: number; comments: number; product_audits: number }
    limits: { projects: number | null; internal_users: number | null; comments: number | null; product_audits: number | null }
  }
}

function legacyLifecycle(status: string | undefined, plan: BillingPlanKey | null | undefined): BillingLifecycle {
  if (status === 'legacy') return 'active'
  if (status === 'active' || status === 'trialing') return status
  if (status === 'past_due') return 'read_only'
  if (plan && status && !['none', 'canceled', 'incomplete_expired'].includes(status)) return 'read_only'
  return 'none'
}

function normalizeBillingSummary(value: BillingSummary | LegacyBillingSummary): BillingSummary {
  const legacy = value as LegacyBillingSummary
  if (!legacy.entitlements) return value as BillingSummary
  const entitlement = legacy.entitlements
  const plans = legacy.plans?.map((plan): BillingPlan => ({
    key: plan.id,
    name: plan.name.replace(/^Cloud /, ''),
    hosting: 'cloud',
    monthlyPriceUsd: plan.monthlyUsd,
    trialDays: 14,
    limits: { projects: plan.projects, internalUsers: plan.internal_users, commentsPerMonth: plan.comments, auditsPerMonth: plan.product_audits, guests: null },
  }))
  const priceEntries = legacy.plans?.map((plan) => [plan.id, { amount: plan.amount, interval: plan.interval }] as const)
  return {
    enabled: legacy.enabled,
    includedPro: entitlement.includedPro,
    paidSubscriptionActive: entitlement.status === 'active' || entitlement.status === 'trialing',
    testMode: legacy.testMode,
    deployment: 'cloud',
    plan: entitlement.plan,
    billingCycle: legacy.billingCycle,
    checkoutPlan: legacy.checkoutPlan,
    lifecycle: legacyLifecycle(entitlement.status, entitlement.plan),
    trialUsed: entitlement.trialUsed,
    cancelAtPeriodEnd: legacy.cancelAtPeriodEnd,
    currentPeriodEnd: legacy.periodEnd,
    canManageSubscription: legacy.canManage,
    canManage: legacy.canManage,
    actions: legacy.actions ?? { checkoutState: false, changePlan: false },
    plans,
    planPrices: priceEntries ? Object.fromEntries(priceEntries) as BillingSummary['planPrices'] : undefined,
    usage: {
      projects: { used: entitlement.usage.projects, limit: entitlement.limits.projects, resetAt: null },
      internalUsers: { used: entitlement.usage.internal_users, limit: entitlement.limits.internal_users, resetAt: null },
      comments: { used: entitlement.usage.comments, limit: entitlement.limits.comments, resetAt: entitlement.resetAt },
      productAudits: { used: entitlement.usage.product_audits, limit: entitlement.limits.product_audits, resetAt: entitlement.resetAt },
    },
  }
}

async function requestJson<T>(url: string, init?: RequestInit, invalidJsonMessage?: string): Promise<T> {
  const response = await fetch(url, init)
  const text = await response.text()

  if (!response.ok) {
    throw responseError(text, response.status)
  }

  try {
    return JSON.parse(text) as T
  } catch {
    if (invalidJsonMessage) throw new Error(invalidJsonMessage)
    const preview = text.slice(0, 80).replace(/\s+/g, ' ').trim()
    throw new Error(`Expected JSON from ${url} but got: ${preview || '(empty body)'}. Is the API server running?`)
  }
}

export function getBillingAvailability(apiBase: string, accessToken: string, signal?: AbortSignal) {
  return requestJson<{ enabled: boolean }>(`${apiBase}/v1/billing?availability=1`, {
    signal,
    headers: { ...authHeaders(accessToken) },
  })
}

export async function getBillingSummary(apiBase: string, accessToken: string, reconcile = false, signal?: AbortSignal) {
  const value = await requestJson<BillingSummary | LegacyBillingSummary>(`${apiBase}/v1/billing${reconcile ? '?reconcile=1' : ''}`, {
    signal,
    cache: 'no-store',
    headers: { ...authHeaders(accessToken) },
  })
  return normalizeBillingSummary(value)
}

export function runBillingAction(apiBase: string, accessToken: string, action: BillingAction, plan?: BillingPlanKey, state?: string, cycle?: 'monthly' | 'yearly') {
  return requestJson<BillingActionResult>(`${apiBase}/v1/billing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ action, ...(plan ? { plan } : {}), ...(state ? { state } : {}), ...(cycle ? { cycle } : {}) }),
  })
}

export function redeemAppsumoCode(apiBase: string, accessToken: string, code: string) {
  return requestJson<{ redeemed: true }>(`${apiBase}/v1/billing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ action: 'redeem_appsumo', code }),
  })
}

export interface AdminUser {
  id: string
  email: string | null
  createdAt: string
  lastSignInAt: string | null
  emailConfirmedAt: string | null
  projectsAsAdminCount: number
  projectsAsMemberCount: number
  superAdmin: boolean
}

export interface AdminProjectMember {
  email: string
  role: 'admin' | 'member' | 'guest'
}

export interface AdminProject {
  publicKey: string
  name: string
  createdAt: string
  commentCount: number
  commentStatusCounts: { pending: number; accepted: number; rejected: number }
  implementationStatusCounts: {
    unassigned: number
    claimed: number
    inProgress: number
    blocked: number
    readyForTesting: number
    done: number
  }
  feedbackShareCount: number
  commentedUrlCount: number
  firstCommentAt: string
  lastCommentAt: string
  claimed: boolean
  members: AdminProjectMember[]
}

export interface AdminPage<T> {
  items: T[]
  nextCursor: string | null
  hasMore: boolean
}

export type AdminProjectSort =
  | 'lastCommentAt'
  | 'createdAt'
  | 'commentCount'
  | 'feedbackShareCount'
  | 'commentedUrlCount'

export type AdminSortDirection = 'asc' | 'desc'

export interface AdminStats {
  accounts: number
  projects: number
  comments: number
  shares: number
  activeAgentPresence: number
  signups: { last24Hours: number; last7Days: number; last30Days: number }
}

// Whether the current user may see the Super Admin section. The server makes
// the real decision on every /v1/admin/* call; this only drives UI visibility.
export function getSuperAdminStatus(apiBase: string, accessToken: string) {
  return requestJson<{ isSuperAdmin: boolean }>(`${apiBase}/v1/admin/me`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function listAdminUsers(apiBase: string, accessToken: string, opts: { cursor?: string | null; limit?: number } = {}) {
  const query = new URLSearchParams()
  if (opts.limit) query.set('limit', String(opts.limit))
  if (opts.cursor) query.set('cursor', opts.cursor)
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return requestJson<AdminPage<AdminUser>>(`${apiBase}/v1/admin/users${suffix}`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function listAdminProjects(apiBase: string, accessToken: string, opts: {
  cursor?: string | null
  limit?: number
  sort?: AdminProjectSort
  direction?: AdminSortDirection
} = {}) {
  const query = new URLSearchParams()
  if (opts.limit) query.set('limit', String(opts.limit))
  if (opts.cursor) query.set('cursor', opts.cursor)
  if (opts.sort) query.set('sort', opts.sort)
  if (opts.direction) query.set('direction', opts.direction)
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return requestJson<AdminPage<AdminProject>>(`${apiBase}/v1/admin/projects${suffix}`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function getAdminStats(apiBase: string, accessToken: string) {
  return requestJson<AdminStats>(`${apiBase}/v1/admin/stats`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function listProjects(apiBase: string, accessToken: string) {
  return requestJson<Project[]>(`${apiBase}/v1/projects`, {
    headers: {
      ...authHeaders(accessToken),
    },
  })
}

export interface ProjectKeyAvailability {
  key: string
  available: boolean
  suggestion: string
}

// Check whether a candidate project key is free, and get a suggested
// alternative (slug + short suffix) when it isn't.
export function checkProjectKeyAvailability(apiBase: string, accessToken: string, key: string) {
  return requestJson<ProjectKeyAvailability>(
    `${apiBase}/v1/projects/availability?key=${encodeURIComponent(key)}`,
    {
      headers: {
        ...authHeaders(accessToken),
      },
    },
  )
}

// Claim a project key as the current user, creating the project with the given
// name if it doesn't exist yet. Replaces the removed POST /v1/projects.
export function claimProject(apiBase: string, accessToken: string, projectKey: string, name: string) {
  return requestJson<Project>(`${apiBase}/v1/projects/claim`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(accessToken),
    },
    body: JSON.stringify({ projectKey, name }),
  })
}

export type ProjectMemberRole = 'owner' | 'admin' | 'member' | 'guest'

export interface ProjectMember {
  userId: string
  email: string | null
  role: ProjectMemberRole
  createdAt: string
}

export interface ProjectMemberRoleChange {
  projectKey: string
  userId: string
  previousRole: ProjectMemberRole
  role: ProjectMemberRole
  changed: boolean
}

export interface ProjectInvite {
  projectKey: string
  email: string
  role: 'admin' | 'member' | 'guest'
  invitedBy: string
  createdAt: string
  expiresAt: string
}

export function listProjectMembers(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<ProjectMember[]>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/members`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function removeProjectMember(apiBase: string, accessToken: string, projectKey: string, userId: string) {
  return requestJson<{ projectKey: string; userId: string }>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: { ...authHeaders(accessToken) } },
  )
}

export function changeProjectMemberRole(
  apiBase: string,
  accessToken: string,
  projectKey: string,
  userId: string,
  role: ProjectMemberRole,
) {
  return requestJson<ProjectMemberRoleChange>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
      body: JSON.stringify({ role }),
    },
  )
}

export type GitHubConnectionStatus = 'disconnected' | 'reconnect_required' | 'connected'

export interface ProjectGitHubStatus {
  githubConnectionStatus: 'disconnected' | 'connected'
}

export interface RepoConfig {
  projectKey: string
  repoUrl: string | null
  githubOwner: string | null
  githubRepo: string | null
  githubConnectionStatus: GitHubConnectionStatus
  localPath: string | null
  defaultBranch: string | null
  installCommand: string | null
  devCommand: string | null
  testCommand: string | null
  buildCommand: string | null
  agentInstructions: string | null
}

export type GitHubRepoConfig = RepoConfig

export interface GitHubInstallationOption {
  id: string
  githubAccountLogin: string
  githubAccountType: 'User' | 'Organization'
  lastVerifiedAt: string
  authorizeUrl: string
}

export interface GitHubInstallOptions {
  installUrl: string
  installations: GitHubInstallationOption[]
}

// Server-side cap for agentInstructions (mirrored from
// api/v1/projects/[projectId]/repo-config.ts AGENT_INSTRUCTIONS_MAX).
export const AGENT_INSTRUCTIONS_MAX = 4000

// Full repo config is admin-gated server-side; GET returns null when the
// project has no config row yet.
export function getProjectRepoConfig(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<RepoConfig | null>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/repo-config`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function getProjectGitHubStatus(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<ProjectGitHubStatus>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/repo-config?view=status`,
    { headers: { ...authHeaders(accessToken) }, cache: 'no-store' },
  )
}

export function getGitHubInstallOptions(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<GitHubInstallOptions>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/github/install`,
    { headers: { ...authHeaders(accessToken) }, cache: 'no-store' },
  )
}

/** What a provider sent back. Only the CRRT user who started the connection can use it. */
export interface ConnectionGrant {
  provider: ExternalWorkProvider
  code: string
  state: string
}

export interface ConnectionReview {
  account: string
  repositoryCount?: number
  projectKey: string
  projectName: string
  confirmation: string
}

export interface FinishedConnection {
  installationToken?: string
  repositories?: unknown[]
  githubAccountLogin?: string
}

function postConnection<T>(apiBase: string, accessToken: string, body: object) {
  return requestJson<T>(`${apiBase}/v1/integrations/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify(body),
  })
}

export function reviewConnection(apiBase: string, accessToken: string, grant: ConnectionGrant) {
  return postConnection<ConnectionReview>(apiBase, accessToken, grant)
}

export function finishConnection(apiBase: string, accessToken: string, input: ConnectionGrant | { confirmation: string }) {
  return postConnection<FinishedConnection>(apiBase, accessToken, { ...input, confirmed: true })
}

export function connectProjectGitHubRepo(
  apiBase: string,
  accessToken: string,
  projectKey: string,
  repoUrl: string,
  installationToken: string,
) {
  return requestJson<GitHubRepoConfig>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/repo-config`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
      body: JSON.stringify({ repoUrl, installationToken }),
    },
  )
}

export function disconnectProjectGitHubRepo(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<GitHubRepoConfig>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/repo-config`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
      body: JSON.stringify({ repoUrl: null }),
    },
  )
}

// Partial patch: absent keys stay untouched, null (or '') clears a field.
export function updateProjectRepoConfig(
  apiBase: string,
  accessToken: string,
  projectKey: string,
  patch: Partial<Pick<RepoConfig, 'localPath' | 'devCommand' | 'testCommand' | 'agentInstructions'>>,
) {
  return requestJson<RepoConfig | null>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/repo-config`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify(patch),
  })
}

// Rename a project (display name only — public key/slug are immutable).
export function renameProject(apiBase: string, accessToken: string, projectKey: string, name: string) {
  return requestJson<Project>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ name }),
  })
}

// Owner only: deletes the project and its feedback, members, invites, shares and integrations.
export async function deleteProject(apiBase: string, accessToken: string, projectKey: string) {
  const response = await fetch(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}`, { method: 'DELETE', headers: authHeaders(accessToken) })
  if (!response.ok) throw responseError(await response.text(), response.status)
}

// Replace the project's domain allowlist. An empty array disables the
// restriction (comments accepted from any origin).
export function updateProjectAllowedOrigins(apiBase: string, accessToken: string, projectKey: string, allowedOrigins: string[]) {
  return requestJson<Project>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ allowedOrigins }),
  })
}

export function listProjectInvites(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<ProjectInvite[]>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/invites`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function inviteProjectMember(apiBase: string, accessToken: string, projectKey: string, email: string, role: 'admin' | 'member' | 'guest' = 'member') {
  return requestJson<ProjectInvite>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/invites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ email, role }),
  })
}

export function cancelProjectInvite(apiBase: string, accessToken: string, projectKey: string, email: string) {
  const query = new URLSearchParams({ email })
  return requestJson<{ projectKey: string; email: string }>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/invites?${query.toString()}`,
    { method: 'DELETE', headers: { ...authHeaders(accessToken) } },
  )
}

export type NotificationKind = 'invite.received' | 'invite.accepted' | 'invite.declined' | 'comment.activity' | 'project.access_requested'

export interface Notification {
  id: string
  userId: string
  kind: NotificationKind
  payload: Record<string, unknown>
  readAt: string | null
  createdAt: string
}

export function listNotifications(apiBase: string, accessToken: string, opts: { unreadOnly?: boolean } = {}) {
  const suffix = opts.unreadOnly ? '?unreadOnly=true' : ''
  return requestJson<Notification[]>(`${apiBase}/v1/notifications${suffix}`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function markNotificationRead(apiBase: string, accessToken: string, id: string) {
  return requestJson<{ id: string }>(`${apiBase}/v1/notifications/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    headers: { ...authHeaders(accessToken) },
  })
}

export function markAllNotificationsRead(apiBase: string, accessToken: string) {
  return requestJson<{ ok: true }>(`${apiBase}/v1/notifications/read-all`, {
    method: 'POST',
    headers: { ...authHeaders(accessToken) },
  })
}

// Pending invites addressed to the current user (across all projects).
export function listInvites(apiBase: string, accessToken: string) {
  return requestJson<ProjectInvite[]>(`${apiBase}/v1/invites`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function acceptInvite(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<{ projectKey: string }>(`${apiBase}/v1/invites/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ projectKey }),
  })
}

export function declineInvite(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<{ projectKey: string }>(`${apiBase}/v1/invites/decline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ projectKey }),
  })
}

export function listComments(apiBase: string, accessToken: string, projectId: string, pageUrl?: string) {
  const query = new URLSearchParams()
  if (pageUrl) query.set('pageUrl', pageUrl)
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return requestJson<CommentRecord[]>(`${apiBase}/v1/projects/${encodeURIComponent(projectId)}/comments${suffix}`, {
    headers: {
      ...authHeaders(accessToken),
    },
  })
}

export function updateCommentVisibility(
  apiBase: string,
  accessToken: string,
  commentId: string,
  visibility: 'shared' | 'internal',
) {
  return requestJson<CommentRecord>(`${apiBase}/v1/comments/${encodeURIComponent(commentId)}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ visibility }),
  })
}

export function updateReviewStatus(apiBase: string, accessToken: string, commentId: string, reviewStatus: CommentRecord['reviewStatus'], expectedUpdatedAt?: string, implementationStatus?: CommentRecord['implementationStatus'], undo?: { captureUndo?: boolean; preserveExternalWork?: boolean; undoToken?: string }) {
  return requestJson<CommentRecord & { undoToken?: string }>(`${apiBase}/v1/comments/${encodeURIComponent(commentId)}/review-status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(accessToken),
    },
    body: JSON.stringify({ reviewStatus, expectedUpdatedAt, implementationStatus, ...undo }),
  })
}

export function updateImplementationStatus(apiBase: string, accessToken: string, commentId: string, implementationStatus: CommentRecord['implementationStatus']) {
  return requestJson<CommentRecord>(`${apiBase}/v1/comments/${encodeURIComponent(commentId)}/implementation-status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(accessToken),
    },
    body: JSON.stringify({ implementationStatus }),
  })
}

export function listExtensionComments(apiBase: string, accessToken: string, page = 1) {
  return requestJson<ExtensionCommentsPage>(`${apiBase}/v1/extension/comments?page=${page}&limit=20`, {
    headers: { ...authHeaders(accessToken) },
  })
}

export function updateExtensionComment(apiBase: string, accessToken: string, commentId: string, body: string) {
  return requestJson<ExtensionCommentRecord>(`${apiBase}/v1/extension/comments/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ body }),
  })
}

export function assignExtensionComment(apiBase: string, accessToken: string, commentId: string, projectId: string) {
  return requestJson<ExtensionCommentRecord>(`${apiBase}/v1/extension/comments/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ projectId }),
  })
}

export async function deleteExtensionComment(apiBase: string, accessToken: string, commentId: string) {
  const response = await fetch(`${apiBase}/v1/extension/comments/${encodeURIComponent(commentId)}`, {
    method: 'DELETE', headers: { ...authHeaders(accessToken) },
  })
  if (!response.ok) throw responseError(await response.text(), response.status)
}

export function bulkAssignExtensionComments(
  apiBase: string,
  accessToken: string,
  selection: ExtensionCommentBulkSelection,
  projectId: string,
) {
  return requestJson<ExtensionCommentBulkResult>(`${apiBase}/v1/extension/comments/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ operation: 'assign', selection, projectId, captureUndo: true }),
  })
}

export function bulkDeleteExtensionComments(
  apiBase: string,
  accessToken: string,
  selection: ExtensionCommentBulkSelection,
) {
  return requestJson<ExtensionCommentBulkResult>(`${apiBase}/v1/extension/comments/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ operation: 'delete', selection }),
  })
}

export function getExternalWorkDraft(apiBase: string, accessToken: string, commentId: string, provider: ExternalWorkProvider = 'github') {
  return requestJson<ExternalWorkDraft>(
    `${apiBase}/v1/comments/${encodeURIComponent(commentId)}/external-work?provider=${provider}`,
    { headers: { ...authHeaders(accessToken) } },
  )
}

/** Which trackers have a destination, so the tracker menu can offer to connect the others. */
export function getProjectTrackers(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<Record<ExternalWorkProvider, { connected: boolean }>>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations`,
    { headers: { ...authHeaders(accessToken) } },
  )
}

export function sendExternalWork(
  apiBase: string,
  accessToken: string,
  commentId: string,
  provider: ExternalWorkProvider,
  draft: { title: string; body: string },
  connection?: string,
) {
  return requestJson<{ issueNumber?: number; issueUrl?: string; externalId?: string; externalKey?: string; externalUrl?: string; createdAt: string; created: boolean }>(
    `${apiBase}/v1/comments/${encodeURIComponent(commentId)}/external-work`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
      body: JSON.stringify({ provider, draft, connection }),
    },
  )
}

export function retryExternalWorkSync(apiBase: string, accessToken: string, commentId: string) {
  return requestJson<{ externalWork: ExternalWorkRecord[] }>(
    `${apiBase}/v1/comments/${encodeURIComponent(commentId)}/external-work-sync`,
    { method: 'POST', headers: { ...authHeaders(accessToken) } },
  )
}

export function createCommentGithubIssue(
  apiBase: string,
  accessToken: string,
  commentId: string,
  draft?: { title: string; body: string },
) {
  return draft
    ? sendExternalWork(apiBase, accessToken, commentId, 'github', draft) as Promise<GitHubIssueCreationResponse>
    : requestJson<GitHubIssueCreationResponse>(
        `${apiBase}/v1/comments/${encodeURIComponent(commentId)}/external-work`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
          body: JSON.stringify({ provider: 'github' }),
        },
      )
}

export function getLinearIntegration(apiBase: string, accessToken: string, projectKey: string, authorize = false) {
  return requestJson<ProjectTrackerIntegration & { authorizeUrl?: string }>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations/linear${authorize ? '?action=authorize' : ''}`,
    { cache: 'no-store', headers: { ...authHeaders(accessToken) } },
  )
}

export function selectLinearTeam(apiBase: string, accessToken: string, projectKey: string, containerId: string) {
  return requestJson<ProjectTrackerIntegration>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations/linear`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) }, body: JSON.stringify({ containerId }) },
  )
}

export function disconnectLinear(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<void>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations/linear`,
    { method: 'DELETE', headers: { ...authHeaders(accessToken) } },
  )
}

export function getJiraIntegration(apiBase: string, accessToken: string, projectKey: string, authorize = false) {
  return requestJson<ProjectTrackerIntegration & { authorizeUrl?: string }>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations/jira${authorize ? '?action=authorize' : ''}`,
    { cache: 'no-store', headers: { ...authHeaders(accessToken) } },
  )
}

export function selectJiraProject(apiBase: string, accessToken: string, projectKey: string, containerId: string) {
  return requestJson<ProjectTrackerIntegration>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations/jira`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) }, body: JSON.stringify({ containerId }) },
  )
}

export function disconnectJira(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<void>(
    `${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/integrations/jira`,
    { method: 'DELETE', headers: { ...authHeaders(accessToken) } },
  )
}

export async function getStorybookIntegration(
  apiBase: string,
  accessToken: string,
  projectKey: string,
  pendingPairing?: StorybookIntegration,
): Promise<StorybookIntegration> {
  const result = await requestJson<StorybookConnectionsResponse>(
    `${apiBase}/v1/storybook/connections?projectKey=${encodeURIComponent(projectKey)}`,
    { cache: 'no-store', headers: { ...authHeaders(accessToken) } },
  )
  const records = Array.isArray(result.connections) ? result.connections : []
  // A replacement must be claimed itself; an older connection is not completion.
  const connections = pendingPairing?.connectionId
    ? records.filter((connection) => connection.id === pendingPairing.connectionId)
    : records
  const connected = connections.find(
    (connection): connection is StorybookConnectionRecord & { claimed_at: string } =>
      !connection.revoked_at && typeof connection.claimed_at === 'string',
  )
  if (connected) {
    return {
      state: 'connected',
      connectionId: connected.id,
      connectedAt: connected.claimed_at,
    }
  }

  const latestAttempt = connections.find((connection) => !connection.revoked_at && !connection.claimed_at)
  if (latestAttempt && Date.parse(latestAttempt.expires_at) <= Date.now()) {
    return {
      state: 'expired',
      connectionId: latestAttempt.id,
      expiresAt: latestAttempt.expires_at,
      message: 'The last connection command expired. Generate a fresh one.',
    }
  }

  if (latestAttempt && pendingPairing?.connectionId === latestAttempt.id && pendingPairing.command) {
    // Only retain a code already held in memory, while the server still accepts it.
    return { ...pendingPairing, expiresAt: latestAttempt.expires_at }
  }

  return latestAttempt
    ? {
        state: 'not_connected',
        message: 'Generate a fresh command to continue. Pairing codes are never stored by CRRT.',
      }
    : { state: 'not_connected' }
}

export async function createStorybookPairing(apiBase: string, accessToken: string, projectKey: string): Promise<StorybookIntegration> {
  const pairing = await requestJson<StorybookPairingResponse | null>(
    `${apiBase}/v1/storybook/pairings`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
      body: JSON.stringify({ projectKey }),
    },
    INVALID_STORYBOOK_PAIRING,
  )
  const { code, expiresAt, connectionId } = pairing ?? {}
  return {
    state: 'waiting',
    command: formatStorybookPairingCommand(code),
    expiresAt,
    connectionId,
  }
}

export function createShare(apiBase: string, accessToken: string, body: Record<string, unknown>) {
  return requestJson<ShareCreationResponse>(`${apiBase}/v1/feedback-shares`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(accessToken),
    },
    body: JSON.stringify(body),
  })
}

export function beginBillingCheckout(apiBase: string, accessToken: string) {
  return requestJson<{ url: string }>(`${apiBase}/v1/billing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    // Without a cycle, Cloud bills monthly.
    body: JSON.stringify({ action: 'checkout', plan: 'pro' }),
  })
}

export function getPrompt(apiBase: string, accessToken: string, shareId: string, target: 'codex' | 'claude-code' | 'generic') {
  return requestJson<{ prompt: string, tokenUrl: string }>(
    `${apiBase}/v1/feedback-shares/${encodeURIComponent(shareId)}/prompt?target=${encodeURIComponent(target)}`,
    {
      headers: {
        ...authHeaders(accessToken),
      },
    },
  )
}

export function fetchProjectSession(apiBase: string, projectKey: string) {
  return requestJson<ProjectSessionResponse>(
    `${apiBase}/v1/public/project?projectKey=${encodeURIComponent(projectKey)}`,
  )
}

export function getPromptByShare(
  apiBase: string,
  slug: string,
  token: string,
  target: 'codex' | 'claude-code' | 'generic',
) {
  return requestJson<SharePromptResponse>(
    `${apiBase}/v1/shares/${encodeURIComponent(slug)}/prompt?target=${encodeURIComponent(target)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  )
}

export function getShareState(apiBase: string, slug: string, token: string) {
  return requestJson<ShareState>(`${apiBase}/v1/agent/shares/${encodeURIComponent(slug)}/state`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })
}

export function getShareEvents(apiBase: string, slug: string, token: string, after: number) {
  return requestJson<ShareEventsResponse>(
    `${apiBase}/v1/agent/shares/${encodeURIComponent(slug)}/events?after=${after}&limit=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  )
}

export function resolvePendingExternalWork(apiBase: string, accessToken: string, commentId: string, provider: ExternalWorkProvider) {
  return requestJson<{resolved: boolean}>(`${apiBase}/v1/comments/${encodeURIComponent(commentId)}/external-work-recovery`, {
    method: 'POST', headers: {'Content-Type': 'application/json', ...authHeaders(accessToken)},
    body: JSON.stringify({provider, confirmCheckedTracker: true}),
  })
}

export function restoreInboxComments(apiBase:string, accessToken:string, projectId:string, items:InboxUndoItem[]) {
  return requestJson<Pick<ExtensionCommentBulkResult,'processedIds'|'skipped'>>(`${apiBase}/v1/extension/comments/restore`, {
    method:'POST', headers:{'Content-Type':'application/json',...authHeaders(accessToken)}, body:JSON.stringify({projectId,items}),
  })
}

/** A terminal running the CRRT MCP listener for this project. */
export interface AgentListener {
  listenerId: string
  label: string
  repoUrl: string
  online: boolean
}

/** One comment sent straight to a listening terminal. */
export interface AgentDispatch {
  dispatchId: string
  commentId: string
  state: string
}

export interface AgentDelivery {
  listeners: AgentListener[]
  dispatches: AgentDispatch[]
}

export function getAgentDelivery(apiBase: string, accessToken: string, projectKey: string) {
  return requestJson<AgentDelivery>(`${apiBase.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(projectKey)}/agent/dispatch`, {
    cache: 'no-store',
    headers: { ...authHeaders(accessToken) },
  })
}

export function sendAgentDispatch(apiBase: string, accessToken: string, projectKey: string, input: {
  listenerId: string
  commentId: string
  expectedUpdatedAt: string
  idempotencyKey: string
}) {
  return requestJson<{ dispatchId: string; state: string }>(`${apiBase.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(projectKey)}/agent/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify(input),
  })
}

export function getWorkspace(apiBase: string, accessToken: string) {
  return requestJson<{ name: string | null }>(`${apiBase}/v1/workspace`, { headers: authHeaders(accessToken) })
}

export function renameWorkspace(apiBase: string, accessToken: string, name: string) {
  return requestJson<{ name: string }>(`${apiBase}/v1/workspace`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ name }),
  })
}

/** A Brain rule: workspace-wide when projectKey is null. `citations` counts next steps that followed it. */
export interface BrainRule {
  id: string
  title: string
  body: string
  projectKey: string | null
  createdAt: string
  updatedAt: string
  /** True for your own workspace's rules; other owners' workspace rules are read-only here. */
  mine: boolean
  citations: number
}

export async function listRules(apiBase: string, accessToken: string) {
  return (await requestJson<{ rules: BrainRule[] }>(`${apiBase}/v1/rules`, { headers: authHeaders(accessToken) })).rules
}

export async function createRule(apiBase: string, accessToken: string, input: { title: string; body: string; projectKey: string | null }) {
  return (await requestJson<{ rule: BrainRule }>(`${apiBase}/v1/rules`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify(input),
  })).rule
}

export async function updateRule(apiBase: string, accessToken: string, ruleId: string, patch: { title: string; body: string }) {
  return (await requestJson<{ rule: BrainRule }>(`${apiBase}/v1/rules/${encodeURIComponent(ruleId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify(patch),
  })).rule
}

export async function deleteRule(apiBase: string, accessToken: string, ruleId: string) {
  const response = await fetch(`${apiBase}/v1/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE', headers: authHeaders(accessToken) })
  if (!response.ok) throw responseError(await response.text(), response.status)
}

export type RuleDecision = 'keep_rule' | 'update_rule'

/** Ready comments grouped by page and element. A paused step waits for the user to answer a rule conflict. */
export interface NextStepRecord {
  id: string
  title: string
  tag: string
  status: 'open' | 'paused'
  createdAt: string
  comments: Array<{ id: string; body: string; authorName: string | null }>
  requesters: string[]
  citations: Array<{ ruleId: string; title: string }>
  conflict: { ruleId: string | null; ruleTitle: string | null; question: string; decision: RuleDecision | null } | null
}

export async function listNextSteps(apiBase: string, accessToken: string, projectKey: string) {
  return (await requestJson<{ steps: NextStepRecord[] }>(`${apiBase}/v1/projects/${encodeURIComponent(projectKey)}/next-steps`, { headers: authHeaders(accessToken) })).steps
}

export async function answerNextStepConflict(apiBase: string, accessToken: string, stepId: string, decision: RuleDecision) {
  await requestJson(`${apiBase}/v1/next-steps/${encodeURIComponent(stepId)}/conflict`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(accessToken) },
    body: JSON.stringify({ decision }),
  })
}

export interface AgentRun {
  id: string
  projectKey: string
  agentLabel: string
  startedAt: string
  endedAt: string
  steps: number
  commentsCompleted: number
  outcome: 'running' | 'completed' | 'blocked' | 'stopped'
}

/** The project's 20 most recent runs, newest first. */
export async function listAgentRuns(apiBase: string, accessToken: string, projectKey: string) {
  return (await requestJson<{ runs: AgentRun[] }>(`${apiBase}/v1/agent-runs?project=${encodeURIComponent(projectKey)}&limit=20`, { headers: authHeaders(accessToken) })).runs
}
