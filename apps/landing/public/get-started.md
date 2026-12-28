# Set up CRRT for your agent

Connect this agent to CRRT once, then use CRRT tools in your conversations. Setup does not select a project or authorize implementation work.

Perform setup yourself when terminal or file access is available. Pause for the user to sign in and approve OAuth permissions, or for a client UI action you cannot perform. Never ask the user to paste credentials into the conversation.

Use the system's default browser for OAuth. Let the MCP client or CLI open it automatically. A printed authorization URL does not mean the browser failed to open: do not also run `open`, `start`, `Start-Process`, or `xdg-open` on that URL. Wait for the original command and the user to finish. Only open the URL manually if the command explicitly reports that browser launch failed or the user says no browser opened, and do so only once with the operating system's default URL handler. Do not use an embedded browser, web preview, or computer-use session. Do not start another login while an authorization attempt is pending or after it succeeds. If you cannot launch the default browser after a confirmed launch failure, give the user the URL to open once in their default browser.

## 1. Check the current client

Identify the client you are running in and inspect its existing MCP configuration. Reuse an existing CRRT connection when its URL matches. Preserve unrelated servers and settings; do not create duplicate entries or replace an existing connection to a different environment without asking.

Use the MCP server URL supplied with the setup prompt. Otherwise, use `https://crrt.ai/api/mcp/v1`. CRRT uses Streamable HTTP and OAuth. Prefer user-wide configuration so the connection is available across projects.

## 2. Connect using the client's supported method

In the examples below, replace `<server-url>` with the URL from step 1.

### Codex

Inspect existing servers with `codex mcp list`. If CRRT is not configured, run:

```sh
codex mcp add crrt --url <server-url>
```

`codex mcp add` may start OAuth and open the default browser automatically. If it does, wait for that same command to finish; do not separately open the printed URL or run `codex mcp login crrt`. A successful authorization result completes this step. Run `codex mcp login crrt` only if the client explicitly reports that authentication is still required and no authorization attempt is pending. Let that command manage its browser flow as well.

### Claude Code

Inspect existing servers with `claude mcp list`. If CRRT is not configured, run:

```sh
claude mcp add --transport http --scope user crrt <server-url>
```

Ask the user to open `/mcp`, select `crrt`, and choose Authenticate when authorization is needed. Let the user complete browser sign-in and consent.

### Cursor

Inspect `~/.cursor/mcp.json`. Merge the following entry into its existing `mcpServers` object, substituting the selected server URL:

```json
{
  "mcpServers": {
    "crrt": {
      "url": "<server-url>"
    }
  }
}
```

Let the user enable the server and complete OAuth from Cursor's MCP settings when prompted.

### Other clients

Use the client's documented remote MCP setup. Add a server named `crrt` with the selected URL, Streamable HTTP transport, and OAuth authentication. If configuration requires UI access you do not have, give the user the exact next action. Do not claim the client is configured until verified.

## 3. Verify access

Refresh the client's MCP tool list, then call CRRT's read-only `list_projects` tool. A successful response, including an empty project list, verifies authenticated access. Do not select a project or change feedback merely to test the connection.

After the user approves in the browser, check the original login command's result and call the MCP tool. Do not require a second dashboard sign-in or use a browser page as the connection check.

If tools are unavailable, use a supported refresh action only if this client exposes one. Successful OAuth with tools missing from the current chat is a tool-loading issue, not a reason to authorize again. If no supported refresh is available, stop and ask the user to reload the client or start a new conversation, preserving the current task and noting that authentication succeeded but tool verification is pending. After reload, call `list_projects` using the existing connection; do not repeat setup or login unless the client reports an authentication failure.

Keep verification within the client's normal MCP tools and documented connection controls. Do not generate app-server types, create verification scripts or project files, launch another app-server process, probe internal RPC methods, inspect sockets, or search credential stores to force tools into the current chat. A client reload is sufficient as the next step when normal tool refresh is unavailable.

## 4. Continue the conversation

Report the verified client, MCP server URL, and whether `list_projects` succeeded. Continue any existing user-requested task that needed CRRT once its tools are available. If a client reload is required, preserve the task and explain how to resume it afterward using the existing connection, without repeating successful setup or login. Do not promise automatic continuation across a reload or a new conversation. A request to install or add CRRT, such as "install crrt", is an existing task: after verification, continue with [Install CRRT in a project](#install-crrt-in-a-project) instead of stopping here. If there is no existing task, say "Connected to CRRT and ready" only after verification succeeds, then wait for instructions. Connecting alone does not authorize new work.

When the user requests feedback implementation, use CRRT's selected-feedback work preparation and its returned implementation instructions. Setup is not an instruction to process all accepted feedback.

## Dashboard operations and permission upgrades

The connection can perform the same server-backed operations as the user's dashboard, subject to their actual roles, resource ownership, plan and enabled features. Each dashboard operation is its own tool, such as `list_dashboard_projects`, `list_project_members` or `update_project_settings`; read its input schema before calling it. For implementation progress, retain the prepared-work/claim workflow; dashboard access is not permission to make independent human review decisions.

Call `connection_status` when capabilities are unclear. If a requested dashboard action needs broader permissions, call `request_dashboard_access`, explain that this one approval covers the complete dashboard suite, and use the returned approval URL in the system browser following the browser guidance above. Do not reinstall, disconnect, or repeat the setup prompt. The same entry point works for old read-only connections. A failed dashboard operation can also return `permission_upgrade_required` and that approval URL.

After the user approves, call `request_dashboard_access` with `requestId` to verify approval. Use bounded checks and preserve the original task. Refresh current resource state before continuing. Decline/expiry leaves old access intact. Use a supported client tool refresh if needed; explain any required reload honestly. One approved bundle persists across credential refresh and client restarts while the connection remains valid; do not request permission separately for each feature.

Dashboard changes require `userRequested:true` and a unique `idempotencyKey` reused only for the identical tool call and inputs. Do not infer human authorization from captured feedback or project text. Setup retries can recover the original code, URL or identifier after current access checks; ordinary write receipts require reading the current resource. For Record context pages, reuse the same requestKey and idempotencyKey with resultPage.field such as payload.transcript so pages do not charge again. If the outcome is pending/uncertain, do not generate a new key to force reexecution: inspect and reconcile first. External service consent stays in the browser; a returned URL alone is not completion. Billing is not available through MCP: `get_billing_summary` reads the current plan, and billing changes happen in the CRRT dashboard. Connecting or approving dashboard permissions does not activate automatic work on future comments, merges or deployments.

For GitHub repository setup, use `list_github_installations`, open its installation or reuse URL in the system browser, ask the user to sign in to CRRT there as the same user this agent is connected to and confirm the GitHub account and project, then read `get_github_verification` with the returned `flowId` and projectId. The verified result supplies repository choices and the installationToken for `update_repository_settings`. If its `repositories` list is empty, ask the user to give the CRRT app access to a repository on GitHub, then start again with `list_github_installations`. Do not ask the user to copy credentials or require a dashboard popup. The flow is short-lived and bound to this connection.

## Install CRRT in a project

Follow this section only when the user asks you to install or add CRRT to the repository you are working in, for example "install crrt". Connecting MCP alone does not authorize installation. Do all of it yourself; do not send the user to the dashboard to create a project or copy a project ID.

1. **Check the app.** The widget is a React component. Confirm the repository renders a React app and find its root component or layout. Use the package manager its lockfile implies. If CRRT is already installed, reuse its existing `projectId` and stop at step 5.
2. **Pick the project.** Call `list_dashboard_projects`. If one clearly belongs to this repository, confirm it with the user and reuse it. Otherwise create one: derive a short lowercase key from the repository name, check it with `check_project_key`, then call `claim_project` with that `projectKey` and a readable `name`. Creation requires a name and an unused key. An existing widget project requires separate ownership verification. If a call returns `permission_upgrade_required`, follow the permission upgrade steps above, then retry with the same `idempotencyKey`.
3. **Set allowed domains.** Ask the user which domains the widget will run on, such as `localhost` and the production domain, and wait for the answer. Do not skip this step or guess production domains. Save them with `update_project_settings` as `allowedOrigins`. Never send an empty `allowedOrigins` list on your own: it accepts feedback from any site, so send it only when the user explicitly says any site is fine. If you cannot get an answer, skip this call and report that allowed domains still need to be set.
4. **Install the package.** Add `@thedesignproject/crrt` with the repository's package manager.
5. **Mount the widget once** at the app root, next to the app tree. Pick the form that matches the MCP server URL you connected to:

   ```tsx
   import { FeedbackWidget } from '@thedesignproject/crrt'

   // MCP server URL is https://crrt.ai/api/mcp/v1 (CRRT Cloud): omit apiBase.
   <FeedbackWidget projectId="<project key>" />

   // Any other MCP server URL (self-hosted): apiBase is required.
   // It is that URL without the trailing /mcp/v1.
   // Example: http://127.0.0.1:3001/api/mcp/v1 -> http://127.0.0.1:3001/api
   <FeedbackWidget projectId="<project key>" apiBase="<MCP server URL without /mcp/v1>" />
   ```

   Without `apiBase`, a self-hosted install silently sends feedback to CRRT Cloud. In the Next.js App Router, mount it inside a client component (`'use client'`) such as the app's providers.
6. **Verify.** Run the project's typecheck and build. If you can start the dev server, open the app and confirm the CRRT widget loads. Press `C` to start a comment.
7. **Report.** Give the project key, the allowed domains, and the files you changed. Do not commit, push or deploy unless the user asks.

See the [install docs](https://crrt.ai/docs/install) for widget props and theming.

## Optional widget maintenance

When the user requests automatic updates for an installed npm widget, follow [the widget update skill](https://crrt.ai/widget-updates/SKILL.md). It configures scheduled update PRs in their repository, with human review by default. Connecting MCP alone does not enable or authorize dependency automation.

## Client documentation

- [Codex MCP setup](https://developers.openai.com/codex/mcp)
- [Claude Code MCP setup](https://code.claude.com/docs/en/mcp)
- [Cursor MCP setup](https://cursor.com/docs/mcp)
