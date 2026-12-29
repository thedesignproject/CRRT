CREATE OR REPLACE FUNCTION public.create_or_increment_comment_activity_notification(
  p_user_id uuid, p_project_key text, p_project_name text, p_comment_id uuid, p_author_name text, p_page_url text
) RETURNS TABLE(id uuid, user_id uuid, kind text, payload jsonb, read_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project_key FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.project_members m
    WHERE m.project_key = p_project_key AND m.user_id = p_user_id AND m.role = 'guest') THEN
    -- Held to the end, so a visibility change waits and then sees this notification.
    PERFORM 1 FROM public.comments c
      WHERE c.id = p_comment_id AND c.project_id = p_project_key AND c.visibility = 'shared' FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  RETURN QUERY SELECT * FROM public.create_or_increment_comment_activity_notification_unchecked(
    p_user_id, p_project_key, p_project_name, p_comment_id, p_author_name, p_page_url
  );
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.drop_internal_comment_from_guest_notifications()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  -- Longer than any delay between a comment and its notification.
  v_delay constant interval := '10 minutes';
  v_group record;
  v_count integer;
  v_latest public.comments%ROWTYPE;
BEGIN
  -- shortcut: a group stores a count, not which comments it counted, so every group that may include this one loses 1.
  -- That can count too few Shared comments, and rarely one too many, when a notification is saved late or out of order.
  -- Store the comment ids if exact counts matter.
  FOR v_group IN
    SELECT n.id, n.payload, n.created_at
    FROM public.notifications n
    JOIN public.project_members m ON m.project_key = NEW.project_id AND m.user_id = n.user_id AND m.role = 'guest'
    WHERE n.kind = 'comment.activity' AND n.payload->>'projectKey' = NEW.project_id
      AND (n.payload->>'latestCommentId' = NEW.id::text OR (
        -- A delayed notification can set the group's time to before a comment it already counts.
        n.created_at + v_delay >= NEW.created_at AND m.created_at <= NEW.created_at + v_delay
        -- A group starts after the previous one is read. Its own read_at can be earlier than its last comment.
        AND NOT EXISTS (SELECT 1 FROM public.notifications r
          WHERE r.user_id = n.user_id AND r.kind = 'comment.activity' AND r.payload->>'projectKey' = NEW.project_id
            AND r.created_at < n.created_at AND r.read_at > NEW.created_at + v_delay AND r.read_at < n.created_at)
      ))
    ORDER BY n.id
    FOR UPDATE OF n
  LOOP
    v_count := coalesce((v_group.payload->>'count')::integer, 1) - 1;
    IF v_group.payload->>'latestCommentId' IS DISTINCT FROM NEW.id::text THEN
      UPDATE public.notifications n SET payload = v_group.payload || jsonb_build_object('count', v_count)
        WHERE n.id = v_group.id AND v_count > 0;
      CONTINUE;
    END IF;
    SELECT c.* INTO v_latest FROM public.comments c
      WHERE c.project_id = NEW.project_id AND c.source = 'widget' AND c.visibility = 'shared'
        AND c.created_at <= v_group.created_at
      ORDER BY c.created_at DESC LIMIT 1;
    IF v_count < 1 OR v_latest.id IS NULL THEN
      DELETE FROM public.notifications n WHERE n.id = v_group.id;
    ELSE
      -- created_at stays, because the check above needs it for the next comment made Internal.
      UPDATE public.notifications n SET payload = v_group.payload || jsonb_build_object(
          'count', v_count, 'latestCommentId', v_latest.id, 'latestAuthorName', v_latest.author_name, 'pageUrl', v_latest.url)
        WHERE n.id = v_group.id;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Only widget comments, which include Storybook's, send bell notifications.
-- Created before the members trigger: removing a member also locks comments first.
CREATE TRIGGER drop_internal_comment_from_guest_notifications AFTER UPDATE OF visibility ON public.comments
FOR EACH ROW WHEN (OLD.visibility = 'shared' AND NEW.visibility = 'internal' AND NEW.source = 'widget' AND NEW.project_id IS NOT NULL)
EXECUTE FUNCTION public.drop_internal_comment_from_guest_notifications();
--> statement-breakpoint
-- What someone was notified about in another role may include Internal comments, so a new guest starts empty.
CREATE FUNCTION public.clear_new_guest_comment_notifications()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.role IS DISTINCT FROM 'guest' THEN
    DELETE FROM public.notifications n WHERE n.user_id = NEW.user_id
      AND n.kind = 'comment.activity' AND n.payload->>'projectKey' = NEW.project_key;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clear_new_guest_comment_notifications AFTER INSERT OR UPDATE OF role ON public.project_members
FOR EACH ROW WHEN (NEW.role = 'guest') EXECUTE FUNCTION public.clear_new_guest_comment_notifications();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.create_or_increment_comment_activity_notification(uuid, text, text, uuid, text, text),
  public.clear_new_guest_comment_notifications(), public.drop_internal_comment_from_guest_notifications() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.create_or_increment_comment_activity_notification(uuid, text, text, uuid, text, text),
  public.clear_new_guest_comment_notifications(), public.drop_internal_comment_from_guest_notifications() TO service_role;
