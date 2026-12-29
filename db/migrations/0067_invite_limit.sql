-- Keep p_window under a day: mcp_cleanup deletes counters older than that.
CREATE FUNCTION public.mcp_reserve_window(p_key text,p_limit integer,p_window interval)
RETURNS integer LANGUAGE plpgsql SET search_path='' AS $$
DECLARE counter public.mcp_limits;
BEGIN
  INSERT INTO public.mcp_limits AS l(key,window_start,attempts) VALUES(p_key,clock_timestamp(),1)
  ON CONFLICT(key) DO UPDATE SET
    attempts=CASE WHEN l.window_start<=EXCLUDED.window_start-p_window THEN 1 ELSE l.attempts+1 END,
    window_start=CASE WHEN l.window_start<=EXCLUDED.window_start-p_window THEN EXCLUDED.window_start ELSE l.window_start END
  RETURNING * INTO counter;
  RETURN CASE WHEN counter.attempts<=p_limit THEN 0
    ELSE greatest(1,ceil(extract(epoch FROM counter.window_start+p_window-clock_timestamp()))) END;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mcp_reserve_window(text,integer,interval) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.mcp_reserve_window(text,integer,interval) TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
