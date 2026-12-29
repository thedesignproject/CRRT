CREATE OR REPLACE FUNCTION public.write_agent_presence(p_share uuid,p_token_hash text,p_agent text,p_status text,p_summary text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_previous public.agent_presence%ROWTYPE;
BEGIN
  PERFORM public.lock_agent_share(p_share,p_token_hash);
  -- One writer per share, so agents arriving together cannot pass the cap.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-presence:' || p_share::text,0));
  SELECT a.* INTO v_previous FROM public.agent_presence a WHERE a.share_id=p_share AND a.agent_id=p_agent;
  IF v_previous.agent_id IS NULL THEN
    -- Nothing shows an agent this long silent, and its events stay.
    DELETE FROM public.agent_presence a WHERE a.share_id=p_share AND a.last_seen_at < clock_timestamp()-interval '90 seconds'
      AND a.agent_id IN (SELECT o.agent_id FROM public.agent_presence o WHERE o.share_id=p_share ORDER BY o.last_seen_at DESC,o.agent_id OFFSET 49);
    IF (SELECT count(*) FROM public.agent_presence a WHERE a.share_id=p_share) >= 50 THEN RAISE EXCEPTION 'agent_limit_reached'; END IF;
  END IF;
  INSERT INTO public.agent_presence(share_id,agent_id,status,summary,last_seen_at) VALUES(p_share,p_agent,p_status,p_summary,now())
    ON CONFLICT(share_id,agent_id) DO UPDATE SET status=EXCLUDED.status,summary=EXCLUDED.summary,last_seen_at=EXCLUDED.last_seen_at;
  IF v_previous.agent_id IS NULL OR v_previous.status IS DISTINCT FROM p_status OR v_previous.summary IS DISTINCT FROM p_summary THEN
    INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
      VALUES(p_share,'agent',p_agent,'presence.updated',jsonb_build_object('status',p_status,'summary',p_summary));
  END IF;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.mcp_work_operation(p_connection uuid,p_actor uuid,p_work uuid,p_agent text,p_comment uuid,p_op text,p_key text,p_summary text,p_request_hash text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE item public.feedback_shares; feedback public.comments; agent text; target text; event text; result record; old_hash text;
BEGIN
  SELECT s.* INTO item FROM public.mcp_workflows w JOIN public.feedback_shares s ON s.id=w.share_id
    WHERE w.share_id=p_work AND w.connection_id=p_connection;
  IF NOT FOUND THEN RAISE EXCEPTION 'work_unavailable'; END IF;
  PERFORM public.lock_feedback_actor(item.project_id,p_actor,'agent:operate');
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:implement');
  PERFORM public.cloud_validate_write(public.cloud_owner(item.project_id));
  PERFORM public.agent_dispatch_guard(p_actor,p_connection,p_work,p_op);
  PERFORM public.lock_agent_share(item.id,item.access_token_hash);
  IF p_agent !~ '^[A-Za-z0-9_-]{1,64}$' OR length(p_summary)>2000 OR p_summary IS NULL OR btrim(p_summary)='' THEN RAISE EXCEPTION 'invalid_agent_request'; END IF;
  agent:='mcp:'||p_work::text||':'||p_agent;
  IF p_op IN ('reading','idle','working','blocked') AND p_comment IS NULL THEN
    PERFORM public.write_agent_presence(item.id,item.access_token_hash,agent,p_op,p_summary);
    RETURN jsonb_build_object('outcome','applied','projectId',item.project_id);
  END IF;
  IF p_op NOT IN ('claim','start','note','block','complete') OR p_key !~ '^[A-Za-z0-9_-]{16,128}$'
    OR p_request_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_agent_request'; END IF;
  -- Serialize the complete retry decision before locking individual comments.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-mcp-op:'||p_work::text||':'||agent||':'||p_key,0));
  SELECT * INTO feedback FROM public.comments WHERE id=p_comment AND project_id=item.project_id AND status='approved' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.feedback_share_items WHERE share_id=p_work AND comment_id=p_comment) THEN RAISE EXCEPTION 'feedback_not_eligible'; END IF;
  SELECT e.payload->>'mcpRequestHash' INTO old_hash FROM public.feedback_operation_keys k JOIN public.feedback_events e ON e.id=k.feedback_event_id
    WHERE k.share_id=p_work AND k.agent_id=agent AND k.idempotency_key=p_key;
  IF FOUND THEN
    IF old_hash IS DISTINCT FROM p_request_hash THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    RETURN jsonb_build_object('outcome','duplicate','projectId',item.project_id,'feedbackId',p_comment,'implementationStatus',feedback.implementation_status);
  END IF;
  IF p_op<>'claim' AND feedback.claimed_by_agent_id IS DISTINCT FROM agent THEN RAISE EXCEPTION 'claim_required'; END IF;
  IF p_op='claim' AND feedback.claimed_by_agent_id=agent THEN
    -- Persist the retry proof without changing reviewer-owned or in-progress status.
    SELECT * INTO result FROM public.apply_agent_feedback_operation_unchecked(item.id,p_comment,agent,p_key,'comment.claim','comment.claimed',
      jsonb_build_object('summary',p_summary,'mcpRequestHash',p_request_hash,'noOp',true),NULL);
    IF result.outcome NOT IN ('applied','duplicate') THEN RAISE EXCEPTION '%',result.outcome; END IF;
    RETURN jsonb_build_object('outcome','duplicate','projectId',item.project_id,'feedbackId',p_comment,'implementationStatus',feedback.implementation_status);
  END IF;
  target:=CASE p_op WHEN 'claim' THEN 'claimed' WHEN 'start' THEN 'in_progress' WHEN 'block' THEN 'blocked' WHEN 'complete' THEN 'ready_for_testing' ELSE NULL END;
  event:=CASE p_op WHEN 'claim' THEN 'comment.claimed' WHEN 'start' THEN 'comment.started' WHEN 'block' THEN 'comment.blocked' WHEN 'complete' THEN 'comment.ready_for_testing' ELSE 'comment.noted' END;
  SELECT * INTO result FROM public.apply_agent_feedback_operation_unchecked(item.id,p_comment,agent,p_key,'comment.'||p_op,event,
    jsonb_build_object('summary',p_summary,'mcpRequestHash',p_request_hash),target);
  IF result.outcome NOT IN ('applied','duplicate') THEN RAISE EXCEPTION '%',result.outcome; END IF;
  -- The work stays recorded even when its presence cannot be stored.
  BEGIN
    PERFORM public.write_agent_presence(item.id,item.access_token_hash,agent,CASE p_op WHEN 'block' THEN 'blocked' WHEN 'complete' THEN 'idle' WHEN 'claim' THEN 'idle' ELSE 'working' END,p_summary);
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RETURN jsonb_build_object('outcome',result.outcome,'projectId',item.project_id,'feedbackId',p_comment,'implementationStatus',coalesce(result.comment_row->>'implementation_status',feedback.implementation_status));
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.write_agent_presence(uuid,text,text,text,text), public.mcp_work_operation(uuid,uuid,uuid,text,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.write_agent_presence(uuid,text,text,text,text), public.mcp_work_operation(uuid,uuid,uuid,text,uuid,text,text,text,text) TO service_role;
