import { isHostnameAllowed } from './origins.js'
import { getProject } from './store.js'

export async function isWidgetGithubOriginAllowed(projectKey: string, origin: string): Promise<boolean> {
  const project = await getProject(projectKey)
  // Credential delivery requires a configured domain even for projects with open feedback.
  if (!project?.allowedOrigins.length) return false
  return isHostnameAllowed(new URL(origin).hostname, project.allowedOrigins)
}
