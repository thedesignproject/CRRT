CREATE OR REPLACE FUNCTION public.accept_project_invite_with_seat(p_user uuid, p_email text, p_project text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text;
  v_invite public.project_invites%ROWTYPE;
BEGIN
  -- Serialize with role changes and removals while allowing invite foreign-key checks.
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT lower(u.email) INTO v_email FROM auth.users u
    WHERE u.id = p_user AND u.email_confirmed_at IS NOT NULL
      AND lower(u.email) = lower(trim(p_email))
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT i.* INTO v_invite FROM public.project_invites i
    WHERE i.project_key = p_project AND i.email = v_email FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key = p_project AND m.user_id = p_user) THEN
      RETURN null;
    END IF;
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_invite.expires_at <= now() OR NOT EXISTS (
    SELECT 1 FROM public.project_members m
    WHERE m.project_key = p_project AND m.user_id = v_invite.invited_by AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  DELETE FROM public.project_invites i WHERE i.project_key = v_invite.project_key AND i.email = v_invite.email;
  INSERT INTO public.project_members (project_key, user_id, role)
    VALUES (v_invite.project_key, p_user, v_invite.role) ON CONFLICT DO NOTHING;
  RETURN v_invite.invited_by;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.accept_project_invite_with_seat(uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.accept_project_invite_with_seat(uuid, text, text) TO service_role;
