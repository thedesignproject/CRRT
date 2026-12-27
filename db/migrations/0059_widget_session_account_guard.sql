CREATE FUNCTION public.exchange_widget_handoff(
  p_code_hash text, p_state_hash text, p_pkce_challenge text, p_project text,
  p_origin text, p_connection uuid, p_token_hash text
)
RETURNS TABLE (user_id uuid, project_key text, origin text, display_name text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  -- Hold the Auth row through consumption so a concurrent account update is serialized.
  WITH active_account AS MATERIALIZED (
    SELECT u.id FROM auth.users u
    JOIN public.widget_auth_sessions s ON s.user_id = u.id
    WHERE s.code_hash = p_code_hash AND s.token_hash IS NULL
      AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= clock_timestamp())
    FOR SHARE OF u
  )
  UPDATE public.widget_auth_sessions s SET token_hash = p_token_hash
  FROM active_account a
  WHERE s.user_id = a.id AND s.code_hash = p_code_hash AND s.state_hash = p_state_hash
    AND s.pkce_challenge = p_pkce_challenge AND s.project_key = p_project AND s.origin = p_origin
    AND s.storybook_connection_id IS NOT DISTINCT FROM p_connection
    AND s.token_hash IS NULL AND s.handoff_expires_at > clock_timestamp()
  RETURNING s.user_id, s.project_key, s.origin, s.display_name, s.expires_at;
$$;
--> statement-breakpoint
CREATE FUNCTION public.read_widget_session(p_token_hash text, p_origin text, p_connection uuid)
RETURNS TABLE (user_id uuid, project_key text, origin text, display_name text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_id, s.project_key, s.origin, s.display_name, s.expires_at
  FROM public.widget_auth_sessions s
  JOIN auth.users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.origin = p_origin AND s.expires_at > clock_timestamp()
    AND s.storybook_connection_id IS NOT DISTINCT FROM p_connection
    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= clock_timestamp());
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.exchange_widget_handoff(text, text, text, text, text, uuid, text),
  public.read_widget_session(text, text, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.exchange_widget_handoff(text, text, text, text, text, uuid, text),
  public.read_widget_session(text, text, uuid) TO service_role;
