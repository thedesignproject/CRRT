CREATE OR REPLACE FUNCTION public.remove_project_member_unfenced(
  p_project_key text,
  p_actor_user_id uuid,
  p_target_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_role text;
  v_role text;
  v_is_owner boolean;
BEGIN
  PERFORM 1
  FROM public.project_members AS member
  WHERE member.project_key = p_project_key
  ORDER BY member.user_id
  FOR UPDATE;

  SELECT member.role
  INTO v_actor_role
  FROM public.project_members AS member
  WHERE member.project_key = p_project_key AND member.user_id = p_actor_user_id;

  IF v_actor_role IS NULL OR v_actor_role <> 'admin' THEN
    RETURN 'forbidden';
  END IF;

  SELECT member.role, member.is_owner
  INTO v_role, v_is_owner
  FROM public.project_members AS member
  WHERE member.project_key = p_project_key AND member.user_id = p_target_user_id;

  IF v_role IS NULL THEN
    RETURN 'not_found';
  END IF;

  IF v_is_owner THEN
    RETURN 'owner_protected';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project_key, 0));

  UPDATE public.comments AS comment
  SET github_issue_lease_token = NULL, github_issue_lease_expires_at = NULL
  WHERE comment.project_id = p_project_key
    AND comment.github_issue_number IS NULL
    AND comment.github_issue_uncertain_at IS NULL
    AND comment.github_issue_lease_expires_at <= now();

  IF EXISTS (
    SELECT 1
    FROM public.comments AS comment
    WHERE comment.project_id = p_project_key
      AND comment.github_issue_number IS NULL
      AND (
        comment.github_issue_lease_token IS NOT NULL
        OR comment.github_issue_uncertain_at IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'github_issue_creation_in_progress';
  END IF;

  DELETE FROM public.project_members AS member
  WHERE member.project_key = p_project_key AND member.user_id = p_target_user_id;

  DELETE FROM public.project_invites AS invite
  USING auth.users AS account
  WHERE invite.project_key = p_project_key
    AND account.id = p_target_user_id
    AND invite.email = lower(account.email);

  RETURN 'removed';
END;
$$;
