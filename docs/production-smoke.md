# Production smoke check

After a successful `Vercel Deploy` push run from this repository's `trunk`,
the Smoke workflow probes `https://crrt.ai/api/v1/public/comments`. It creates a
marked comment, confirms the same marker is returned, and deletes it again. Cleanup
retries for about 90 seconds while the comment's notification email is being
sent. The run fails if cleanup is still refused. The workflow uses the production custom domain and does not follow
redirects.

1. Before merging, create the `production-smoke` Actions environment with a
   selected deployment branch rule for `trunk` and no tag rules. Allow this
   environment to run automatically after trunk deployments.
2. Put `SMOKE_PROJECT_KEY` and `SMOKE_CLEANUP_TOKEN` in that environment. Their
   values must match the production API configuration. The project must be a
   dedicated public smoke project that permits `crrt.ai` if its origin
   allowlist is configured. Remove the corresponding repository or organization
   copies available to this repository. Plan for the previous smoke job to
   fail during the move if it runs before the merge.
3. The production custom domain serves the API without Vercel Deployment
   Protection. Remove the old repository `VERCEL_AUTOMATION_BYPASS_SECRET`
   after verifying that no other workflow uses it. Retire its Vercel credential
   if it has no other consumers. If rotating the cleanup token, coordinate the
   update in GitHub with the production API configuration.
4. After the merge, watch the first successful trunk deployment and its Smoke
   run. Check for a POST 201, GET 200 with the marker, and cleanup 204. A
   preview deployment should never start a smoke job.
