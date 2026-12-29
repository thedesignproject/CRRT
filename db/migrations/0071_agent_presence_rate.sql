CREATE OR REPLACE FUNCTION public.write_agent_presence(p_share uuid,p_token_hash text,p_agent text,p_status text,p_summary text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_previous public.agent_presence%ROWTYPE; v_wait integer;
BEGIN
  PERFORM public.lock_agent_share(p_share,p_token_hash);
  -- One writer per share, so agents arriving together cannot pass the cap.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-presence:' || p_share::text,0));
  v_wait := public.mcp_reserve_window('agent-presence:' || p_share::text,120,interval '1 minute');
  IF v_wait > 0 THEN RAISE EXCEPTION 'rate_limited' USING DETAIL=v_wait::text; END IF;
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
REVOKE ALL ON FUNCTION public.write_agent_presence(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.write_agent_presence(uuid,text,text,text,text) TO service_role;
