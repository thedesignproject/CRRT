CREATE OR REPLACE FUNCTION public.document_command(p_actor uuid,p_id uuid,p_action text,p_input jsonb,p_key text,p_hash text,p_access integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.documents; f public.document_feedback; r public.document_revisions;
  m public.project_members; old public.document_operations; result jsonb; v_key text; n integer; v_role text; v_mode text; v_project text; v_home text; v_creator_active boolean;
BEGIN
  v_key:=coalesce(p_actor::text,'guest') || ':' || p_id::text || ':' || p_key;
  PERFORM pg_advisory_xact_lock(hashtextextended('document:' || p_id::text,0));
  SELECT * INTO d FROM public.documents WHERE id=p_id;
  SELECT * INTO old FROM public.document_operations WHERE key=v_key;
  -- Match membership RPCs and FK cascades: projects before documents/members.
  PERFORM 1 FROM public.projects WHERE public_key IN (d.project_id,old.project_id,p_input->>'projectId') ORDER BY public_key FOR SHARE;
  SELECT * INTO d FROM public.documents WHERE id=p_id FOR UPDATE;
  v_project:=coalesce(d.project_id,old.project_id,p_input->>'projectId');
  SELECT * INTO m FROM public.project_members WHERE user_id=p_actor AND project_key=v_project FOR SHARE;
  IF p_actor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_actor AND deleted_at IS NULL AND (banned_until IS NULL OR banned_until<now())) THEN RAISE EXCEPTION 'forbidden'; END IF;
  -- Not v_project: an assign names its target there, and roles in the target give no control yet.
  v_home:=CASE WHEN d.id IS NULL THEN old.project_id ELSE d.project_id END;
  v_creator_active:=v_home IS NULL OR EXISTS(SELECT 1 FROM public.project_members c WHERE c.project_key=v_home AND c.user_id=coalesce(d.created_by,old.owner_id) AND c.role IN ('admin','member'));
  IF v_creator_active AND p_actor=coalesce(d.created_by,old.owner_id) THEN v_role:='admin';
  ELSIF NOT v_creator_active AND m.role='admin' THEN v_role:='admin';
  ELSIF d.access_mode='project' OR (d.id IS NULL AND old.project_id IS NOT NULL) THEN v_role:=m.role;
  ELSIF d.access_mode='private' AND EXISTS(SELECT 1 FROM public.document_invites i JOIN auth.users u ON lower(u.email)=i.email WHERE i.document_id=p_id AND u.id=p_actor) THEN v_role:='reader'; END IF;
  IF p_action='create' AND old.key IS NULL THEN
    IF p_actor IS NULL OR (v_project IS NOT NULL AND (m.role IS NULL OR m.role='guest')) THEN RAISE EXCEPTION 'forbidden'; END IF;
    v_role:='admin';
  END IF;
  IF p_action='comment' THEN
    IF v_role='guest' THEN RAISE EXCEPTION 'forbidden'; END IF;
    IF v_role IS NULL AND (d.access_mode IN ('link','password') AND d.sharing AND NOT d.archived AND d.published_revision IS NOT NULL AND p_access=d.access_version) IS NOT TRUE THEN RAISE EXCEPTION 'forbidden'; END IF;
  ELSIF v_role IS NULL OR v_role IN ('guest','reader') OR (p_action IN ('publish','sharing','archive','delete','assign','invite') AND v_role<>'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF old.key IS NOT NULL THEN
    IF old.request_hash<>p_hash OR old.action<>p_action THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    RETURN old.result;
  END IF;
  IF p_action='create' THEN
    IF d.id IS NOT NULL THEN RAISE EXCEPTION 'version_conflict'; END IF;
    PERFORM public.cloud_require_write(coalesce(public.cloud_owner(v_project),p_actor));
    INSERT INTO public.documents(id,project_id,title,body,created_by) VALUES(p_id,v_project,p_input->>'title',coalesce(p_input->>'body',''),p_actor) RETURNING * INTO d;
  ELSE
    IF d.id IS NULL THEN RAISE EXCEPTION 'document_not_found'; END IF;
    -- These documents block deleting the project, so removing them can't depend on an active plan.
    IF p_action<>'delete' OR v_creator_active THEN PERFORM public.cloud_require_write(coalesce(public.cloud_owner(d.project_id),d.created_by)); END IF;
    IF p_action NOT IN ('comment','review','progress') AND d.version IS DISTINCT FROM (p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'version_conflict'; END IF;
    IF d.archived AND p_action NOT IN ('archive','delete') THEN RAISE EXCEPTION 'document_archived'; END IF;
    CASE p_action
    WHEN 'save' THEN UPDATE public.documents SET title=p_input->>'title',body=p_input->>'body' WHERE id=p_id;
    WHEN 'publish' THEN
      n:=coalesce(d.published_revision,0)+1;
      INSERT INTO public.document_revisions(document_id,number,title,body,summary,actor_id,agent_id) VALUES(p_id,n,d.title,d.body,p_input->>'summary',p_actor,p_input->>'agentId');
      UPDATE public.documents SET published_revision=n WHERE id=p_id;
    WHEN 'restore' THEN
      SELECT * INTO r FROM public.document_revisions WHERE document_id=p_id AND number=(p_input->>'revision')::integer;
      IF NOT FOUND THEN RAISE EXCEPTION 'revision_not_found'; END IF;
      UPDATE public.documents SET title=r.title,body=r.body WHERE id=p_id;
    WHEN 'sharing' THEN
      v_mode:=coalesce(p_input->>'accessMode',CASE WHEN (p_input->>'sharing')::boolean THEN CASE WHEN coalesce(p_input->>'passwordHash',d.password_hash) IS NULL THEN 'link' ELSE 'password' END ELSE 'private' END);
      IF v_mode='project' AND d.project_id IS NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
      UPDATE public.documents SET access_mode=v_mode,sharing=v_mode<>'private',
        password_hash=CASE WHEN v_mode<>'password' THEN NULL WHEN p_input ? 'passwordHash' THEN p_input->>'passwordHash' ELSE password_hash END,
        access_version=access_version+1,share_key=CASE WHEN coalesce((p_input->>'rotateLink')::boolean,false) THEN gen_random_uuid() ELSE share_key END WHERE id=p_id;
    WHEN 'assign' THEN
      IF d.project_id IS NOT NULL AND d.project_id IS DISTINCT FROM p_input->>'projectId' THEN
        IF m.role IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'project_admin_required'; END IF;
        IF p_input->>'projectId' IS NULL AND NOT v_creator_active THEN RAISE EXCEPTION 'document_needs_project'; END IF;
      END IF;
      IF p_input->>'projectId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.project_members WHERE project_key=p_input->>'projectId' AND user_id=p_actor AND role IN ('admin','member')) THEN RAISE EXCEPTION 'forbidden'; END IF;
      UPDATE public.documents SET project_id=p_input->>'projectId',access_version=access_version+1 WHERE id=p_id;
    WHEN 'invite' THEN
      IF (p_input->>'remove')::boolean THEN DELETE FROM public.document_invites WHERE document_id=p_id AND email=lower(p_input->>'email');
      ELSE INSERT INTO public.document_invites(document_id,email) VALUES(p_id,lower(p_input->>'email')) ON CONFLICT DO NOTHING; END IF;
      UPDATE public.documents SET access_version=access_version+1 WHERE id=p_id;
    WHEN 'archive' THEN UPDATE public.documents SET archived=(p_input->>'archived')::boolean,access_version=access_version+1 WHERE id=p_id;
    WHEN 'delete' THEN DELETE FROM public.documents WHERE id=p_id;
    WHEN 'comment' THEN
      IF NOT EXISTS(SELECT 1 FROM public.document_revisions WHERE document_id=p_id AND number=(p_input->>'revision')::integer) THEN RAISE EXCEPTION 'revision_not_found'; END IF;
      IF (v_role IS NULL OR v_role='reader') AND (p_input->>'revision')::integer<>d.published_revision AND p_input->>'parentId' IS NULL THEN RAISE EXCEPTION 'revision_not_found'; END IF;
      IF p_input->>'parentId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.document_feedback WHERE id=(p_input->>'parentId')::uuid AND document_id=p_id AND parent_id IS NULL AND revision=(p_input->>'revision')::integer) THEN RAISE EXCEPTION 'feedback_not_found'; END IF;
      INSERT INTO public.document_feedback(document_id,revision,parent_id,quote,prefix,suffix,target,body,author,actor_id)
        VALUES(p_id,(p_input->>'revision')::integer,(p_input->>'parentId')::uuid,coalesce(p_input->>'quote',''),coalesce(p_input->>'prefix',''),coalesce(p_input->>'suffix',''),p_input->'target',p_input->>'body',p_input->>'author',p_actor) RETURNING * INTO f;
    WHEN 'review','progress' THEN
      SELECT * INTO f FROM public.document_feedback WHERE id=(p_input->>'feedbackId')::uuid AND document_id=p_id AND parent_id IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'feedback_not_found'; END IF;
      IF f.version IS DISTINCT FROM (p_input->>'feedbackVersion')::integer THEN RAISE EXCEPTION 'version_conflict'; END IF;
      IF p_action='review' THEN UPDATE public.document_feedback SET review_status=p_input->>'reviewStatus',implementation_status=coalesce(p_input->>'implementationStatus','unassigned'),claimed_by=NULL,version=version+1 WHERE id=f.id;
      ELSE
        IF coalesce(p_input->>'agentId','') !~ '^[A-Za-z0-9_-]{1,64}$' THEN RAISE EXCEPTION 'claim_required'; END IF;
        IF coalesce(p_input->>'operation','') NOT IN ('claim','start','block','complete') THEN RAISE EXCEPTION 'invalid_action'; END IF;
        IF f.review_status<>'accepted' OR f.implementation_status IN ('done','ready_for_testing') THEN RAISE EXCEPTION 'feedback_not_eligible'; END IF;
        IF f.claimed_by IS NOT NULL AND f.claimed_by<>p_input->>'agentId' THEN RAISE EXCEPTION 'claim_conflict'; END IF;
        IF p_input->>'operation'<>'claim' AND f.claimed_by IS DISTINCT FROM p_input->>'agentId' THEN RAISE EXCEPTION 'claim_required'; END IF;
        UPDATE public.document_feedback SET progress_updates=progress_updates || jsonb_build_array(jsonb_build_object('operation',p_input->>'operation','summary',p_input->>'summary','agentId',p_input->>'agentId','createdAt',clock_timestamp())),claimed_by=p_input->>'agentId',implementation_status=CASE p_input->>'operation' WHEN 'complete' THEN 'ready_for_testing' WHEN 'block' THEN 'blocked' ELSE 'in_progress' END,version=version+1 WHERE id=f.id;
      END IF;
    ELSE RAISE EXCEPTION 'invalid_action';
    END CASE;
    IF p_action NOT IN ('comment','review','progress','delete') THEN UPDATE public.documents SET version=version+1,updated_at=clock_timestamp() WHERE id=p_id RETURNING * INTO d; END IF;
  END IF;
  result:=jsonb_build_object('id',p_id,'version',d.version,'publishedRevision',d.published_revision,'feedbackId',f.id);
  INSERT INTO public.document_operations(key,document_id,project_id,owner_id,actor_id,action,request_hash,result) VALUES(v_key,p_id,d.project_id,d.created_by,p_actor,p_action,p_hash,result);
  RETURN result;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.delete_owned_project(p_project text, p_actor uuid)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_documents integer;
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key=p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key=p_project AND m.user_id=p_actor AND m.is_owner) THEN
    RETURN 'forbidden';
  END IF;
  -- Without a project these would go back to creators who no longer control them.
  -- Raised, not returned: code from before this check reads any other status as deleted.
  SELECT count(*) INTO v_documents FROM public.documents d WHERE d.project_id=p_project AND NOT EXISTS (
    SELECT 1 FROM public.project_members c WHERE c.project_key=p_project AND c.user_id=d.created_by AND c.role IN ('admin','member'));
  IF v_documents>0 THEN RAISE EXCEPTION 'project_has_documents:%', v_documents; END IF;
  -- Waits for any tracker export in flight on this project's comments.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:'||p_project,0));
  DELETE FROM public.comments c WHERE c.project_id=p_project;
  DELETE FROM public.notifications n WHERE n.payload->>'projectKey'=p_project;
  DELETE FROM public.projects p WHERE p.public_key=p_project;
  RETURN 'deleted';
END;
$$;
