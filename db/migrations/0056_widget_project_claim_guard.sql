CREATE OR REPLACE FUNCTION public.claim_project(
  p_user_id uuid,
  p_project_key text,
  p_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_project_key IS NULL OR p_project_key = '' THEN
    RETURN jsonb_build_object('status', 'invalid_input');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-project-claim:' || p_project_key, 0));

  IF EXISTS (SELECT 1 FROM public.projects WHERE public_key = p_project_key) THEN
    RETURN jsonb_build_object('status', 'already_claimed');
  END IF;

  IF p_name IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  INSERT INTO public.projects (public_key, slug, name, allowed_origins, claimable)
  VALUES (p_project_key, p_project_key, p_name, '{}', false)
  ON CONFLICT DO NOTHING
  RETURNING * INTO v_project;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'already_claimed');
  END IF;

  INSERT INTO public.project_repo_configs (project_key, default_branch)
  VALUES (p_project_key, 'main')
  ON CONFLICT (project_key) DO NOTHING;

  INSERT INTO public.project_members (project_key, user_id, role, is_owner)
  VALUES (p_project_key, p_user_id, 'admin', true);

  RETURN jsonb_build_object(
    'status', 'claimed',
    'project', jsonb_build_object(
      'public_key', v_project.public_key,
      'slug', v_project.slug,
      'name', v_project.name,
      'allowed_origins', v_project.allowed_origins,
      'created_at', v_project.created_at,
      'updated_at', v_project.updated_at
    )
  );
END;
$$;
