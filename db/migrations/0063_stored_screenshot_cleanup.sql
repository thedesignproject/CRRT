CREATE OR REPLACE FUNCTION public.delete_owned_project(p_project text, p_actor uuid)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key=p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key=p_project AND m.user_id=p_actor AND m.is_owner) THEN
    RETURN 'forbidden';
  END IF;
  -- Waits for any tracker export in flight on this project's comments.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:'||p_project,0));
  DELETE FROM public.comments c WHERE c.project_id=p_project;
  DELETE FROM public.notifications n WHERE n.payload->>'projectKey'=p_project;
  DELETE FROM public.projects p WHERE p.public_key=p_project;
  RETURN 'deleted';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER comments_extension_image_cleanup AFTER DELETE ON public.comments
FOR EACH ROW WHEN (OLD.screenshot_storage_path IS NOT NULL)
EXECUTE FUNCTION public.enqueue_extension_image_cleanup();
