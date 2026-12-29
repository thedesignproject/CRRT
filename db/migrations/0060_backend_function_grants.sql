DO $$
DECLARE
  v_name text;
  v_function regprocedure;
  v_revokees text;
BEGIN
  SELECT concat_ws(', ', 'PUBLIC', string_agg(quote_ident(rolname), ', ')) INTO v_revokees
    FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated');

  FOREACH v_name IN ARRAY ARRAY[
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
  ] LOOP
    v_function := to_regprocedure(v_name);
    CONTINUE WHEN v_function IS NULL;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_function, v_revokees);
    IF to_regrole('service_role') IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_function);
    END IF;
  END LOOP;
END;
$$;
