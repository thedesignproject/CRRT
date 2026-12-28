REVOKE ALL ON FUNCTION public.claim_project(uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.claim_project(uuid, text, text) TO service_role;
