CREATE OR REPLACE FUNCTION public.submit_project_access_request(p_project text, p_user uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text;
  v_request public.project_access_requests%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.projects WHERE public_key = p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'ineligible'); END IF;
  SELECT lower(email) INTO v_email FROM auth.users
    WHERE id = p_user AND email_confirmed_at IS NOT NULL FOR SHARE;
  IF v_email IS NULL THEN RETURN jsonb_build_object('outcome', 'unverified'); END IF;
  PERFORM 1 FROM public.project_email_domains
    WHERE project_key = p_project AND domain = split_part(v_email, '@', 2) FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'ineligible'); END IF;
  IF EXISTS (SELECT 1 FROM public.project_members WHERE project_key = p_project AND user_id = p_user)
    OR EXISTS (SELECT 1 FROM public.project_invites WHERE project_key = p_project AND email = v_email AND expires_at > now())
  THEN RETURN jsonb_build_object('outcome', 'already_has_access'); END IF;
  SELECT * INTO v_request FROM public.project_access_requests
    WHERE project_key = p_project AND user_id = p_user FOR UPDATE;
  IF FOUND THEN
    IF v_request.status = 'pending' THEN
      RETURN jsonb_build_object('outcome', 'existing', 'request', to_jsonb(v_request));
    END IF;
    IF v_request.status = 'declined' AND v_request.reviewed_at > now() - interval '7 days' THEN
      RETURN jsonb_build_object('outcome', 'cooldown');
    END IF;
    UPDATE public.project_access_requests SET status = 'pending', email = v_email,
      attempt = attempt + 1, requested_at = now(), reviewed_at = null, reviewed_by = null, granted_role = null
      WHERE id = v_request.id RETURNING * INTO v_request;
  ELSE
    INSERT INTO public.project_access_requests (project_key, user_id, email)
      VALUES (p_project, p_user, v_email) RETURNING * INTO v_request;
  END IF;
  -- Persist once per submitted attempt in the same transaction as the request.
  INSERT INTO public.notifications (user_id, kind, payload)
    SELECT m.user_id, 'project.access_requested', jsonb_build_object(
      'projectKey', p_project, 'projectName', p.name, 'email', v_request.email,
      'requestId', v_request.id, 'attempt', v_request.attempt)
    FROM public.project_members m JOIN public.projects p ON p.public_key = m.project_key
    WHERE m.project_key = p_project AND m.role = 'admin'
    ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('outcome', 'created', 'request', to_jsonb(v_request));
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.suggest_domain_projects(p_user uuid)
RETURNS TABLE (project_key text, name text, domain text, status text, retry_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.public_key, p.name, d.domain, r.status,
    CASE WHEN r.status = 'declined' THEN r.reviewed_at + interval '7 days' END
  FROM auth.users u
  JOIN public.project_email_domains d ON d.domain = split_part(lower(u.email), '@', 2)
  JOIN public.projects p ON p.public_key = d.project_key
  LEFT JOIN public.project_access_requests r ON r.project_key = p.public_key AND r.user_id = u.id
  WHERE u.id = p_user AND u.email_confirmed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key = p.public_key AND m.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.project_invites i WHERE i.project_key = p.public_key AND i.email = lower(u.email) AND i.expires_at > now())
  ORDER BY p.name, p.public_key;
$$;
