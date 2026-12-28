DO $$
DECLARE
  v_problems text;
BEGIN
  SELECT string_agg(format('%s owned by %I: %s %s execute', p.oid::regprocedure, pg_get_userbyid(p.proowner),
      r.name, CASE WHEN r.allowed THEN 'cannot' ELSE 'can' END), '; ' ORDER BY f.position, r.name)
    INTO v_problems
  FROM unnest(ARRAY[
    'public.write_github_repo_connection_if_admin(text, uuid, integer, text, text, text, text)',
    'public.update_comment_review_status(uuid, text, text)',
    'public.claim_comment_github_issue(uuid, text, uuid, integer, boolean)',
    'public.finalize_comment_github_issue(uuid, text, uuid, integer, text, timestamptz)',
    'public.release_comment_github_issue(uuid, text, uuid)',
    'public.mark_comment_github_issue_uncertain(uuid, text, uuid)',
    'public.reset_comment_github_issue_attempt(uuid, text, uuid)',
    'public.reserve_comment_activity_email(text, integer)',
    'public.release_comment_activity_email_reservation(text, integer)',
    'public.admin_projects_with_comments(integer)',
    'public.admin_user_project_counts()'
  ]) WITH ORDINALITY AS f(signature, position)
  JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(f.signature)
  CROSS JOIN (VALUES ('public', false), ('anon', false), ('authenticated', false), ('service_role', true)) AS r(name, allowed)
  -- CASE keeps the privilege check from running for a role that does not exist.
  WHERE CASE WHEN r.name = 'public' OR to_regrole(r.name) IS NOT NULL
    THEN has_function_privilege(r.name, p.oid, 'EXECUTE') <> r.allowed END;

  IF v_problems IS NOT NULL THEN
    RAISE EXCEPTION 'Backend function grants are not as expected. %. As the owner of each function, run REVOKE ALL ON FUNCTION <function> FROM PUBLIC, anon, authenticated and GRANT EXECUTE ON FUNCTION <function> TO service_role, then migrate again.', v_problems;
  END IF;
END;
$$;
