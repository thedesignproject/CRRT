import { sql } from 'drizzle-orm'
import {
  foreignKey,
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  pgView,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

// These functions accompany the generated Record migration. Runtime callers
// remain on Supabase RPC; only service_role may invoke these transactions.
export const recordSql = `
CREATE FUNCTION public.record_refresh_state(p_id uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE failed jsonb;
BEGIN
  SELECT failure INTO failed FROM public.recording_jobs WHERE recording_id=p_id AND stage<>'cleanup' AND state='failed' ORDER BY stage LIMIT 1;
  IF FOUND THEN UPDATE public.recordings SET state='failed',failure=failed WHERE id=p_id;
  ELSIF EXISTS(SELECT 1 FROM public.recording_jobs WHERE recording_id=p_id AND stage='alignment' AND state='done') THEN
    UPDATE public.recordings SET state='ready',failure=NULL WHERE id=p_id;
  ELSE UPDATE public.recordings SET state='processing',failure=NULL WHERE id=p_id; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_owner_deleted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  NEW.deleted_at:=coalesce(NEW.deleted_at,now()); NEW.updated_at:=now(); NEW.revision:=OLD.revision+1;
  INSERT INTO public.recording_jobs(recording_id,stage,available_at) VALUES(NEW.id,'cleanup',now()+interval '2 hours')
    ON CONFLICT(recording_id,stage) DO NOTHING;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER record_owner_deleted BEFORE UPDATE OF owner_id ON public.recordings
  FOR EACH ROW WHEN (OLD.owner_id IS NOT NULL AND NEW.owner_id IS NULL) EXECUTE FUNCTION public.record_owner_deleted();
--> statement-breakpoint
CREATE FUNCTION public.record_create(p_actor uuid,p_id uuid,p_input jsonb,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.recordings;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text,5959));
  SELECT * INTO r FROM public.recordings WHERE owner_id=p_actor AND client_key=(p_input->>'clientKey')::uuid;
  IF FOUND THEN
    IF r.request_hash<>p_input->>'requestHash' OR r.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'record_conflict'; END IF;
    RETURN to_jsonb(r);
  END IF;
  IF (SELECT count(*) FROM public.recordings WHERE owner_id=p_actor AND cleaned_at IS NULL)>=p_limit THEN
    RAISE EXCEPTION 'record_quota';
  END IF;
  INSERT INTO public.recordings(id,owner_id,storage_prefix,client_key,request_hash,share_hash,title,source,consent,storage_provider,storage_bucket)
    VALUES(p_id,p_actor,p_actor::text||'/'||p_id::text,(p_input->>'clientKey')::uuid,p_input->>'requestHash',p_input->>'shareHash',
      p_input->>'title',p_input->>'source',p_input->'consent',coalesce(p_input->>'storageProvider','supabase'),coalesce(p_input->>'storageBucket','record-media')) RETURNING * INTO r;
  INSERT INTO public.recording_usage(recording_id,actor_id,request_key,resource,amount)
    VALUES(r.id,p_actor,r.client_key,'recording',1);
  RETURN to_jsonb(r);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_command(p_actor uuid,p_id uuid,p_action text,p_input jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.recordings; a jsonb; total bigint; project text; artifact public.recording_artifacts; derived bigint;
BEGIN
  -- The same owner lock serializes quota reservations across their recordings.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text,5959));
  SELECT * INTO r FROM public.recordings WHERE id=p_id AND owner_id=p_actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'record_not_found'; END IF;
  IF p_action='title' THEN
    UPDATE public.recordings SET title=p_input->>'title' WHERE id=p_id;
  ELSIF p_action='project' THEN
    project:=p_input->>'projectKey';
    IF project IS NOT NULL THEN
      PERFORM 1 FROM public.project_members m JOIN public.projects p ON p.public_key=m.project_key
        WHERE m.project_key=project AND m.user_id=p_actor AND m.role IN ('admin','member')
        AND (NOT p.widget_private OR p.feedback_access='team' OR m.role='admin') FOR SHARE OF m,p;
      IF NOT FOUND THEN RAISE EXCEPTION 'record_forbidden'; END IF;
    END IF;
    UPDATE public.recordings SET project_key=project WHERE id=p_id;
  ELSIF p_action='share' THEN
    UPDATE public.recordings SET share_hash=p_input->>'shareHash' WHERE id=p_id;
  ELSIF p_action='upload' THEN
    IF r.manifest_hash IS NOT NULL THEN RAISE EXCEPTION 'record_conflict'; END IF;
    a:=p_input->'artifact';
    IF EXISTS(SELECT 1 FROM public.recording_artifacts WHERE id=(a->>'id')::uuid) THEN
      IF NOT EXISTS(SELECT 1 FROM public.recording_artifacts WHERE id=(a->>'id')::uuid AND recording_id=p_id
        AND path=a->>'path' AND bytes=(a->>'bytes')::bigint AND sha256=a->>'sha256' AND mime=a->>'mime'
        AND kind=a->>'kind' AND offset_ms=(a->>'offsetMs')::integer) THEN RAISE EXCEPTION 'record_conflict'; END IF;
    ELSE
      SELECT coalesce(sum(reserved_bytes),0) INTO total FROM public.recordings WHERE owner_id=p_actor AND cleaned_at IS NULL;
      -- Storage signatures bind the object path, not its declared byte length.
      -- Reserve the bucket's full 1 GiB object limit until HEAD verifies the
      -- immutable object, so lying about size cannot bypass account quotas.
      IF total+1073741824>(p_input->>'byteLimit')::bigint THEN RAISE EXCEPTION 'record_quota'; END IF;
      IF (SELECT count(*) FROM public.recording_artifacts WHERE recording_id=p_id)>=32 THEN RAISE EXCEPTION 'record_quota'; END IF;
      INSERT INTO public.recording_artifacts(id,recording_id,kind,path,mime,bytes,sha256,offset_ms)
        VALUES((a->>'id')::uuid,p_id,a->>'kind',a->>'path',a->>'mime',(a->>'bytes')::bigint,a->>'sha256',(a->>'offsetMs')::integer);
      UPDATE public.recordings SET reserved_bytes=reserved_bytes+1073741824 WHERE id=p_id;
      INSERT INTO public.recording_usage(recording_id,actor_id,request_key,resource,amount)
        VALUES(p_id,p_actor,(a->>'id')::uuid,'storage_bytes',(a->>'bytes')::bigint);
    END IF;
    UPDATE public.recordings SET state='uploading' WHERE id=p_id;
  ELSIF p_action='complete' THEN
    SELECT * INTO artifact FROM public.recording_artifacts WHERE recording_id=p_id AND id=(p_input->>'artifactId')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'record_not_found'; END IF;
    IF artifact.verified_at IS NOT NULL THEN RETURN to_jsonb(r); END IF;
    UPDATE public.recording_artifacts SET verified_at=now() WHERE id=artifact.id;
    UPDATE public.recordings SET reserved_bytes=reserved_bytes-1073741824+artifact.bytes WHERE id=p_id;
  ELSIF p_action='finalize' THEN
    IF r.manifest_hash IS NOT NULL THEN
      IF r.manifest_hash<>p_input->>'manifestHash' THEN RAISE EXCEPTION 'record_conflict'; END IF;
      RETURN to_jsonb(r);
    END IF;
    derived:=2097152*(1+jsonb_array_length(p_input->'manifest'->'events')+
      (SELECT count(*) FROM jsonb_array_elements(p_input->'manifest'->'events') e WHERE e ? 'crop'));
    SELECT coalesce(sum(reserved_bytes),0) INTO total FROM public.recordings WHERE owner_id=p_actor AND cleaned_at IS NULL;
    IF total+derived>coalesce((p_input->>'byteLimit')::bigint,5368709120) THEN RAISE EXCEPTION 'record_quota'; END IF;
    IF NOT EXISTS(SELECT 1 FROM public.recording_artifacts WHERE recording_id=p_id AND kind='screen')
      OR EXISTS(SELECT 1 FROM public.recording_artifacts WHERE recording_id=p_id AND verified_at IS NULL) THEN
      RAISE EXCEPTION 'record_upload_incomplete';
    END IF;
    IF (SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'mime',mime,'bytes',bytes,'sha256',sha256,'offsetMs',offset_ms) ORDER BY id)
          FROM public.recording_artifacts WHERE recording_id=p_id AND kind IN ('screen','camera','audio'))
      IS DISTINCT FROM (SELECT jsonb_agg(entry ORDER BY (entry->>'id')::uuid) FROM jsonb_array_elements(p_input->'manifest'->'artifacts') entry) THEN
      RAISE EXCEPTION 'record_artifact_mismatch';
    END IF;
    INSERT INTO public.recording_events(recording_id,id,sequence,kind,at_ms,data)
      SELECT p_id,(e->>'id')::uuid,(e->>'sequence')::integer,e->>'kind',(e->>'atMs')::integer,e
      FROM jsonb_array_elements(p_input->'manifest'->'events') e;
    UPDATE public.recordings SET state='processing',manifest_hash=p_input->>'manifestHash',
      manifest=p_input->'manifest',duration_ms=(p_input->'manifest'->>'durationMs')::integer,
      derivation_reserved_bytes=derived,reserved_bytes=reserved_bytes+derived WHERE id=p_id;
    INSERT INTO public.recording_jobs(recording_id,stage) VALUES(p_id,'metadata'),(p_id,'transcription'),(p_id,'alignment');
  ELSIF p_action='retry' THEN
    IF NOT EXISTS(SELECT 1 FROM public.recording_jobs WHERE recording_id=p_id AND stage=p_input->>'stage'
      AND state='failed' AND (failure->>'retryable')::boolean) THEN RAISE EXCEPTION 'record_conflict'; END IF;
    UPDATE public.recording_jobs SET state='pending',attempts=0,failure=NULL,available_at=now()
      WHERE recording_id=p_id AND stage=p_input->>'stage';
    PERFORM public.record_refresh_state(p_id);
  ELSIF p_action='delete' THEN
    UPDATE public.recordings SET deleted_at=now() WHERE id=p_id;
    INSERT INTO public.recording_jobs(recording_id,stage,available_at) VALUES(p_id,'cleanup',now()+interval '2 hours')
      ON CONFLICT(recording_id,stage) DO NOTHING;
  ELSE RAISE EXCEPTION 'record_invalid'; END IF;
  UPDATE public.recordings SET revision=revision+1,updated_at=now() WHERE id=p_id RETURNING * INTO r;
  RETURN to_jsonb(r);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_claim(p_stage text,p_lease uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE j public.recording_jobs;
BEGIN
  SELECT q.* INTO j FROM public.recording_jobs q JOIN public.recordings r ON r.id=q.recording_id
    WHERE q.stage=p_stage AND (q.state='pending' OR (q.state='running' AND q.lease_until<now()))
      AND q.available_at<=now() AND (p_stage='cleanup' OR (r.deleted_at IS NULL AND r.owner_id IS NOT NULL))
      AND (p_stage<>'alignment' OR NOT EXISTS(SELECT 1 FROM public.recording_jobs deps
        WHERE deps.recording_id=q.recording_id AND deps.stage IN ('metadata','transcription') AND deps.state<>'done'))
    ORDER BY q.available_at,q.recording_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.recording_jobs SET state='running',attempts=attempts+1,lease_token=p_lease,lease_until=now()+interval '5 minutes'
    WHERE recording_id=j.recording_id AND stage=j.stage RETURNING * INTO j;
  RETURN to_jsonb(j);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_finish(p_id uuid,p_stage text,p_lease uuid,p_output jsonb,p_failure jsonb DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.recordings; j public.recording_jobs; a jsonb; owner uuid; added bigint;
BEGIN
  SELECT owner_id INTO owner FROM public.recordings WHERE id=p_id;
  IF owner IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(owner::text,5959)); END IF;
  SELECT * INTO r FROM public.recordings WHERE id=p_id FOR UPDATE;
  SELECT * INTO j FROM public.recording_jobs WHERE recording_id=p_id AND stage=p_stage AND state='running'
    AND lease_token=p_lease AND lease_until>now() FOR UPDATE;
  IF NOT FOUND OR (r.deleted_at IS NOT NULL AND p_stage<>'cleanup') THEN RETURN false; END IF;
  IF p_failure IS NOT NULL THEN
    UPDATE public.recording_jobs SET state=CASE WHEN p_stage='cleanup' OR ((p_failure->>'retryable')::boolean AND attempts<3) THEN 'pending' ELSE 'failed' END,
      failure=p_failure,available_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer)),lease_token=NULL,lease_until=NULL
      WHERE recording_id=p_id AND stage=p_stage RETURNING * INTO j;
    IF p_stage<>'cleanup' THEN PERFORM public.record_refresh_state(p_id); END IF;
    RETURN true;
  END IF;
  IF p_stage='metadata' THEN
    SELECT coalesce(sum((entry->>'bytes')::bigint),0) INTO added FROM jsonb_array_elements(p_output->'artifacts') entry;
    IF added>r.derivation_reserved_bytes OR (SELECT coalesce(sum(reserved_bytes),0) FROM public.recordings WHERE owner_id=owner AND cleaned_at IS NULL)-r.derivation_reserved_bytes+added>(p_output->>'byteLimit')::bigint THEN
      RAISE EXCEPTION 'record_quota';
    END IF;
    FOR a IN SELECT * FROM jsonb_array_elements(p_output->'artifacts') LOOP
      INSERT INTO public.recording_artifacts(id,recording_id,kind,path,mime,bytes,sha256,verified_at)
        VALUES((a->>'id')::uuid,p_id,a->>'kind',a->>'path',a->>'mime',(a->>'bytes')::bigint,a->>'sha256',now());
      INSERT INTO public.recording_usage(recording_id,actor_id,request_key,resource,amount)
        VALUES(p_id,owner,(a->>'id')::uuid,'storage_bytes',(a->>'bytes')::bigint);
    END LOOP;
    INSERT INTO public.recording_keyframes(recording_id,id,event_id,at_ms,artifact_id,crop_artifact_id)
      SELECT p_id,(f->>'id')::uuid,(f->>'eventId')::uuid,(f->>'atMs')::integer,(f->>'artifactId')::uuid,(f->>'cropArtifactId')::uuid
      FROM jsonb_array_elements(p_output->'keyframes') f;
    UPDATE public.recordings SET media_metadata=p_output->'metadata',reserved_bytes=reserved_bytes-r.derivation_reserved_bytes+added,derivation_reserved_bytes=0 WHERE id=p_id;
  ELSIF p_stage='transcription' THEN
    INSERT INTO public.recording_transcript_segments(recording_id,id,start_ms,end_ms,text,provider,language)
      SELECT p_id,s->>'id',(s->>'startMs')::integer,(s->>'endMs')::integer,s->>'text',p_output->>'source',p_output->>'language'
      FROM jsonb_array_elements(p_output->'segments') s;
  ELSIF p_stage='alignment' THEN
    UPDATE public.recording_keyframes k SET segment_ids=coalesce((SELECT jsonb_agg(s.id ORDER BY s.start_ms,s.id)
      FROM public.recording_transcript_segments s WHERE s.recording_id=p_id AND k.at_ms BETWEEN greatest(0,s.start_ms-3000) AND s.end_ms+3000),'[]'::jsonb)
      WHERE k.recording_id=p_id;
  ELSIF p_stage='cleanup' THEN
    IF r.deleted_at IS NULL THEN RETURN false; END IF;
    DELETE FROM public.recording_events WHERE recording_id=p_id;
    DELETE FROM public.recording_keyframes WHERE recording_id=p_id;
    DELETE FROM public.recording_transcript_segments WHERE recording_id=p_id;
    DELETE FROM public.recording_artifacts WHERE recording_id=p_id;
    UPDATE public.recordings SET cleaned_at=coalesce(cleaned_at,now()),manifest=NULL,consent=NULL,media_metadata=NULL,project_key=NULL,brain_references='[]',reserved_bytes=0,derivation_reserved_bytes=0,title='Deleted recording' WHERE id=p_id;
  END IF;
  UPDATE public.recording_jobs SET state='done',failure=NULL,lease_token=NULL,lease_until=NULL,
    available_at=CASE WHEN p_stage='cleanup' THEN now()+interval '1 hour' ELSE available_at END WHERE recording_id=p_id AND stage=p_stage;
  IF p_stage<>'cleanup' THEN PERFORM public.record_refresh_state(p_id); END IF;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_sweep() RETURNS integer LANGUAGE plpgsql SET search_path='' AS $$
DECLARE affected integer;
BEGIN
  UPDATE public.recordings SET deleted_at=now() WHERE deleted_at IS NULL AND
    (owner_id IS NULL OR (manifest_hash IS NULL AND abandoned_at<now()))
    AND id IN (SELECT id FROM public.recordings WHERE deleted_at IS NULL AND (owner_id IS NULL OR (manifest_hash IS NULL AND abandoned_at<now())) LIMIT 1000);
  INSERT INTO public.recording_jobs(recording_id,stage,available_at)
    SELECT id,'cleanup',greatest(deleted_at+interval '2 hours',updated_at+interval '2 hours') FROM public.recordings
    WHERE deleted_at IS NOT NULL AND cleaned_at IS NULL ON CONFLICT(recording_id,stage) DO NOTHING;
  GET DIAGNOSTICS affected=ROW_COUNT;
  -- Keep the immutable prefix after clearing artifact metadata. Reconcile
  -- tombstones too, so an externally delayed storage write cannot be orphaned.
  UPDATE public.recording_jobs SET state='pending',available_at=now() WHERE stage='cleanup' AND state='done' AND available_at<=now()
    AND recording_id IN (SELECT q.recording_id FROM public.recording_jobs q JOIN public.recordings r ON r.id=q.recording_id
      WHERE q.stage='cleanup' AND q.state='done' AND q.available_at<=now() AND r.deleted_at IS NOT NULL AND r.cleaned_at IS NOT NULL
      ORDER BY q.available_at,q.recording_id LIMIT 1000);
  RETURN affected;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_charge_payload(p_actor uuid,p_id uuid,p_key uuid,p_limit integer,p_revision integer,p_project text,p_prices text[] DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.recordings; sponsor uuid; billing public.billing_accounts;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text,5959));
  SELECT * INTO r FROM public.recordings WHERE id=p_id AND owner_id=p_actor AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'record_not_found'; END IF;
  IF r.revision IS DISTINCT FROM p_revision OR r.project_key IS DISTINCT FROM p_project THEN RAISE EXCEPTION 'record_conflict'; END IF;
  sponsor:=p_actor;
  IF r.project_key IS NOT NULL THEN
    PERFORM public.lock_feedback_actor(r.project_key,p_actor,'agent:operate');
    SELECT user_id INTO sponsor FROM public.project_members WHERE project_key=r.project_key AND is_owner FOR SHARE;
    IF sponsor IS NULL THEN RAISE EXCEPTION 'record_forbidden'; END IF;
  END IF;
  IF p_prices IS NOT NULL THEN
    SELECT * INTO billing FROM public.billing_accounts WHERE user_id=sponsor FOR SHARE;
    IF NOT FOUND OR NOT (coalesce(billing.is_legacy,false) OR coalesce((billing.plan IN ('pro','studio') AND billing.price_id=ANY(p_prices)
      AND billing.period_start<=now() AND billing.period_end>now()
      AND (billing.subscription_status IN ('active','trialing') OR (billing.subscription_status='past_due' AND billing.grace_until>now()))),false)) THEN
      RAISE EXCEPTION 'record_upgrade_required';
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM public.recording_usage WHERE recording_id=p_id AND actor_id=p_actor AND request_key=p_key AND resource='agent_payload') THEN RETURN; END IF;
  IF (SELECT count(*) FROM public.recording_usage WHERE actor_id=p_actor AND resource='agent_payload' AND created_at>=date_trunc('day',now()))>=p_limit THEN RAISE EXCEPTION 'record_quota'; END IF;
  INSERT INTO public.recording_usage(recording_id,actor_id,request_key,resource,amount) VALUES(p_id,p_actor,p_key,'agent_payload',1);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_usage_summary(p_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('recordings',(SELECT count(*) FROM public.recordings WHERE owner_id=p_actor AND cleaned_at IS NULL),
    'storageBytes',(SELECT coalesce(sum(reserved_bytes),0) FROM public.recordings WHERE owner_id=p_actor AND cleaned_at IS NULL),
    'agentPayloadsToday',(SELECT count(*) FROM public.recording_usage WHERE actor_id=p_actor AND resource='agent_payload' AND created_at>=date_trunc('day',now())));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_create(uuid,uuid,jsonb,integer),public.record_command(uuid,uuid,text,jsonb),
  public.record_claim(text,uuid),public.record_finish(uuid,text,uuid,jsonb,jsonb),public.record_sweep(),public.record_charge_payload(uuid,uuid,uuid,integer,integer,text,text[]),public.record_usage_summary(uuid),public.record_refresh_state(uuid),public.record_owner_deleted()
  FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.record_create(uuid,uuid,jsonb,integer),public.record_command(uuid,uuid,text,jsonb),
  public.record_claim(text,uuid),public.record_finish(uuid,text,uuid,jsonb,jsonb),public.record_sweep(),public.record_charge_payload(uuid,uuid,uuid,integer,integer,text,text[]),public.record_usage_summary(uuid),public.record_refresh_state(uuid)
  TO service_role;
--> statement-breakpoint
GRANT ALL ON public.recordings,public.recording_artifacts,public.recording_events,public.recording_keyframes,
  public.recording_transcript_segments,public.recording_jobs,public.recording_usage TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`;

// Record is independent of comments. Source objects survive failed processing
// and account deletion until a durable cleanup job has removed private media.
export const recordings = pgTable('recordings', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').references(() => authUsers.id, { onDelete: 'set null' }),
  storagePrefix: text('storage_prefix').notNull(),
  storageProvider: text('storage_provider').notNull().default('supabase'),
  storageBucket: text('storage_bucket').notNull().default('record-media'),
  projectKey: text('project_key').references(() => projects.publicKey, { onDelete: 'set null' }),
  clientKey: uuid('client_key').notNull(),
  requestHash: text('request_hash').notNull(),
  shareHash: text('share_hash').notNull().unique(),
  title: text('title').notNull(),
  source: text('source').notNull(),
  state: text('state').notNull().default('recording'),
  durationMs: integer('duration_ms'),
  manifestHash: text('manifest_hash'),
  manifest: jsonb('manifest'),
  mediaMetadata: jsonb('media_metadata'),
  consent: jsonb('consent'),
  failure: jsonb('failure'),
  brainReferences: jsonb('brain_references').notNull().default(sql`'[]'::jsonb`),
  revision: integer('revision').notNull().default(0),
  reservedBytes: bigint('reserved_bytes', { mode: 'number' }).notNull().default(0),
  derivationReservedBytes: bigint('derivation_reserved_bytes', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  abandonedAt: timestamp('abandoned_at', { withTimezone: true }).notNull().default(sql`now()+interval '24 hours'`),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  cleanedAt: timestamp('cleaned_at', { withTimezone: true }),
}, t => ({
  client: uniqueIndex('recordings_owner_client').on(t.ownerId, t.clientKey),
  library: index('recordings_library').on(t.ownerId, t.createdAt),
  cleanup: index('recordings_cleanup').on(t.deletedAt, t.abandonedAt),
  source: check('recordings_source', sql`${t.source} in ('tab','window','screen')`),
  state: check('recordings_state', sql`${t.state} in ('recording','uploading','processing','ready','failed')`),
  duration: check('recordings_duration', sql`${t.durationMs} >= 0`),
  bytes: check('recordings_bytes', sql`${t.reservedBytes} >= 0`),
  storage: check('recordings_storage_provider', sql`${t.storageProvider} in ('supabase','r2')`),
})).enableRLS()

export const recordingArtifacts = pgTable('recording_artifacts', {
  id: uuid('id').primaryKey(),
  recordingId: uuid('recording_id').notNull().references(() => recordings.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  path: text('path').notNull().unique(),
  mime: text('mime').notNull(),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  offsetMs: integer('offset_ms').notNull().default(0),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  multipartId: text('multipart_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  recording: index('recording_artifacts_recording').on(t.recordingId),
  bytes: check('recording_artifacts_bytes', sql`${t.bytes}>0`),
  offset: check('recording_artifacts_offset', sql`${t.offsetMs}>=0`),
  kind: check('recording_artifacts_kind', sql`${t.kind} in ('screen','camera','audio','keyframe','crop','thumbnail')`),
})).enableRLS()

export const recordingEvents = pgTable('recording_events', {
  recordingId: uuid('recording_id').notNull().references(() => recordings.id, { onDelete: 'cascade' }),
  id: uuid('id').notNull(),
  sequence: integer('sequence').notNull(),
  kind: text('kind').notNull(),
  atMs: integer('at_ms').notNull(),
  data: jsonb('data').notNull(),
}, t => ({
  pk: primaryKey({ columns: [t.recordingId, t.id] }),
  sequence: uniqueIndex('recording_events_sequence').on(t.recordingId, t.sequence),
  clock: check('recording_events_clock', sql`${t.atMs}>=0 AND ${t.sequence}>=0`),
  kind: check('recording_events_kind', sql`${t.kind} in ('mark','click','route')`),
})).enableRLS()

export const recordingTranscriptSegments = pgTable('recording_transcript_segments', {
  recordingId: uuid('recording_id').notNull().references(() => recordings.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  startMs: integer('start_ms').notNull(),
  endMs: integer('end_ms').notNull(),
  text: text('text').notNull(),
  provider: text('provider').notNull(),
  language: text('language').notNull(),
}, t => ({
  pk: primaryKey({ columns: [t.recordingId, t.id] }),
  clock: check('recording_transcript_clock', sql`${t.startMs}>=0 AND ${t.endMs}>=${t.startMs}`),
})).enableRLS()

export const recordingKeyframes = pgTable('recording_keyframes', {
  recordingId: uuid('recording_id').notNull().references(() => recordings.id, { onDelete: 'cascade' }),
  id: uuid('id').notNull(),
  eventId: uuid('event_id'),
  atMs: integer('at_ms').notNull(),
  artifactId: uuid('artifact_id').notNull().references(() => recordingArtifacts.id, { onDelete: 'cascade' }),
  cropArtifactId: uuid('crop_artifact_id').references(() => recordingArtifacts.id, { onDelete: 'set null' }),
  segmentIds: jsonb('segment_ids').notNull().default(sql`'[]'::jsonb`),
}, t => ({
  pk: primaryKey({ columns: [t.recordingId, t.id] }),
  clock: check('recording_keyframes_clock', sql`${t.atMs}>=0`),
})).enableRLS()

export const recordingJobs = pgTable('recording_jobs', {
  recordingId: uuid('recording_id').notNull().references(() => recordings.id, { onDelete: 'cascade' }),
  stage: text('stage').notNull(),
  state: text('state').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  leaseToken: uuid('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  failure: jsonb('failure'),
}, t => ({
  pk: primaryKey({ columns: [t.recordingId, t.stage] }),
  queue: index('recording_jobs_queue').on(t.state, t.availableAt),
  stage: check('recording_jobs_stage', sql`${t.stage} in ('metadata','transcription','alignment','cleanup')`),
  state: check('recording_jobs_state', sql`${t.state} in ('pending','running','done','failed')`),
})).enableRLS()

export const recordingUsage = pgTable('recording_usage', {
  recordingId: uuid('recording_id').notNull().references(() => recordings.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  requestKey: uuid('request_key').notNull(),
  resource: text('resource').notNull(),
  amount: bigint('amount', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  pk: primaryKey({ columns: [t.recordingId, t.actorId, t.requestKey, t.resource] }),
  resource: check('recording_usage_resource', sql`${t.resource} in ('recording','storage_bytes','agent_payload')`),
  amount: check('recording_usage_amount', sql`${t.amount}>=0`),
})).enableRLS()

export const recordingTranscriptionLimits = pgTable('recording_transcription_limits', {
  identity: text('identity').primaryKey(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  requests: integer('requests').notNull().default(0),
  bytes: bigint('bytes', { mode: 'number' }).notNull().default(0),
}, t => ({
  identity: check('recording_transcription_identity', sql`${t.identity} = 'global' or ${t.identity} ~ '^[a-f0-9]{64}$'`),
  usage: check('recording_transcription_usage', sql`${t.requests} >= 0 and ${t.bytes} >= 0`),
})).enableRLS()

// One short transaction reserves both budgets before provider dispatch. No
// refund: failures/timeouts/crashes may still incur provider spend.
export const recordTranscriptionSql = `
CREATE FUNCTION public.reserve_record_transcription(p_client text,p_bytes bigint,p_client_requests integer,p_client_bytes bigint,p_global_requests integer,p_global_bytes bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE g public.recording_transcription_limits; c public.recording_transcription_limits;
  hour_start timestamptz:=date_trunc('hour',now(),'UTC'); day_start timestamptz:=date_trunc('day',now(),'UTC');
BEGIN
  IF p_client IS NULL OR p_client !~ '^[a-f0-9]{64}$' OR p_bytes IS NULL OR p_bytes<1 OR p_bytes>33554432
    OR p_client_requests IS NULL OR p_client_requests<1 OR p_client_bytes IS NULL OR p_client_bytes<1
    OR p_global_requests IS NULL OR p_global_requests<1 OR p_global_bytes IS NULL OR p_global_bytes<1 THEN
    RAISE EXCEPTION 'record_transcription_invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('record-transcription-budget',5959));
  INSERT INTO public.recording_transcription_limits(identity,window_start) VALUES('global',day_start) ON CONFLICT DO NOTHING;
  SELECT * INTO g FROM public.recording_transcription_limits WHERE identity='global' FOR UPDATE;
  IF g.window_start<>day_start THEN g.requests:=0; g.bytes:=0; END IF;
  IF g.requests>=p_global_requests OR p_bytes>p_global_bytes-g.bytes THEN RETURN false; END IF;
  INSERT INTO public.recording_transcription_limits(identity,window_start) VALUES(p_client,hour_start) ON CONFLICT DO NOTHING;
  SELECT * INTO c FROM public.recording_transcription_limits WHERE identity=p_client FOR UPDATE;
  IF c.window_start<>hour_start THEN c.requests:=0; c.bytes:=0; END IF;
  IF c.requests>=p_client_requests OR p_bytes>p_client_bytes-c.bytes THEN RETURN false; END IF;
  UPDATE public.recording_transcription_limits SET window_start=day_start,requests=g.requests+1,bytes=g.bytes+p_bytes WHERE identity='global';
  UPDATE public.recording_transcription_limits SET window_start=hour_start,requests=c.requests+1,bytes=c.bytes+p_bytes WHERE identity=p_client;
  DELETE FROM public.recording_transcription_limits WHERE identity<>'global' AND window_start<hour_start-interval '1 day';
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reserve_record_transcription(text,bigint,integer,bigint,integer,bigint) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.reserve_record_transcription(text,bigint,integer,bigint,integer,bigint) TO service_role;
--> statement-breakpoint
GRANT ALL ON public.recording_transcription_limits TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`

// Row Level Security: every table below has RLS enabled with NO permissive
// policy (migration 0004_enable_rls), i.e. deny-all for the `anon` /
// `authenticated` roles. This is required because the publishable (anon) key
// ships in the dashboard bundle — without RLS anyone could query these tables
// directly via the Supabase REST API. The API reaches them through the
// service-role client (`getServiceSupabase`), which bypasses RLS and does its
// own authorization. `notifications` is the exception: it has a
// `notifications_select_own` policy (migration 0002) so the dashboard can
// subscribe to its own rows over realtime with the authenticated key.

export const projects = pgTable('projects', {
  publicKey: text('public_key').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  allowedOrigins: text('allowed_origins').array().notNull().default(sql`'{}'`),
  widgetPrivate: boolean('widget_private').notNull().default(false),
  feedbackAccess: text('feedback_access').notNull().default('team'),
  claimable: boolean('claimable').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ feedbackAccessCheck: check('projects_feedback_access_check', sql`${t.feedbackAccess} in ('team', 'admins')`) }))

// userId / invitedBy reference auth.users(id). Drizzle can't model the auth
// schema, so the FK is added in the migration SQL by hand (see DRIZZLE-GUIDE.md).
export const projectMembers = pgTable(
  'project_members',
  {
    projectKey: text('project_key')
      .notNull()
      .references(() => projects.publicKey, { onDelete: 'cascade' }),
    // References auth.users(id) ON DELETE CASCADE. Drizzle cannot model the
    // auth schema, so the generated migration adds this cross-schema FK.
    userId: uuid('user_id').notNull(),
    role: text('role').notNull(),
    isOwner: boolean('is_owner').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.projectKey, t.userId] }),
    userIdx: index('project_members_user_id_idx').on(t.userId),
    oneOwnerIdx: uniqueIndex('project_members_one_owner_idx')
      .on(t.projectKey)
      .where(sql`${t.isOwner}`),
    roleCheck: check('project_members_role_check', sql`${t.role} in ('admin', 'member', 'guest')`),
    ownerRoleCheck: check('project_members_owner_role_check', sql`not ${t.isOwner} or ${t.role} = 'admin'`),
  }),
)

// A GitHub App installation may be reused across multiple CRRT projects, and
// organization installations may be accessible to multiple CRRT users. Keep
// the private GitHub installation id behind an opaque row id and scope every
// runtime lookup by user_id.
export const githubUserInstallations = pgTable(
  'github_user_installations',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull(),
    installationId: text('installation_id').notNull(),
    githubAccountId: text('github_account_id').notNull(),
    githubAccountLogin: text('github_account_login').notNull(),
    githubAccountType: text('github_account_type').notNull(),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userIdx: index('github_user_installations_user_id_idx').on(t.userId),
    userInstallationUnique: uniqueIndex('github_user_installations_user_installation_unique')
      .on(t.userId, t.installationId),
    accountTypeCheck: check(
      'github_user_installations_account_type_check',
      sql`${t.githubAccountType} in ('User', 'Organization')`,
    ),
  }),
).enableRLS()

// Global super-admin allowlist. Membership grants cross-tenant read access
// through the `/api/v1/admin/*` endpoints. `user_id` references auth.users(id);
// as with project_members, Drizzle can't model the auth schema so that FK is
// added by hand in the migration SQL. Grant by inserting a row.
export const superAdmins = pgTable('super_admins', {
  userId: uuid('user_id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const projectInvites = pgTable(
  'project_invites',
  {
    projectKey: text('project_key')
      .notNull()
      .references(() => projects.publicKey, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull().default('member'),
    invitedBy: uuid('invited_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull().default(sql`now() + interval '7 days'`),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.projectKey, t.email] }),
    emailIdx: index('project_invites_email_idx').on(t.email),
    roleCheck: check('project_invites_role_check', sql`${t.role} in ('admin', 'member', 'guest')`),
    emailLowerCheck: check('project_invites_email_lower_check', sql`${t.email} = lower(${t.email})`),
  }),
)

// Reference only: not exported, so Drizzle does not manage Supabase's auth table.
const authUsers = pgSchema('auth').table('users', { id: uuid('id').primaryKey() })

// Company email discovery is separate from widget origin restrictions.
export const projectEmailDomains = pgTable('project_email_domains', {
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  domain: text('domain').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.projectKey, t.domain] }),
  domainIdx: index('project_email_domains_domain_idx').on(t.domain),
  normalized: check('project_email_domains_normalized', sql`${t.domain} = lower(${t.domain}) and length(${t.domain}) <= 253 and ${t.domain} ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'`),
})).enableRLS()

export const projectAccessRequests = pgTable('project_access_requests', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  status: text('status').notNull().default('pending'),
  attempt: integer('attempt').notNull().default(1),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewedBy: uuid('reviewed_by').references(() => authUsers.id, { onDelete: 'set null' }),
  grantedRole: text('granted_role'),
}, (t) => ({
  userProject: uniqueIndex('project_access_requests_user_project_idx').on(t.projectKey, t.userId),
  userIdx: index('project_access_requests_user_idx').on(t.userId),
  statusCheck: check('project_access_requests_status_check', sql`${t.status} in ('pending', 'approved', 'declined')`),
  roleCheck: check('project_access_requests_role_check', sql`${t.grantedRole} in ('admin', 'member', 'guest')`),
  attemptCheck: check('project_access_requests_attempt_check', sql`${t.attempt} > 0`),
  emailCheck: check('project_access_requests_email_check', sql`${t.email} = lower(${t.email})`),
  reviewCheck: check('project_access_requests_review_check', sql`(${t.status} = 'pending' and ${t.reviewedAt} is null and ${t.grantedRole} is null) or (${t.status} = 'declined' and ${t.reviewedAt} is not null and ${t.grantedRole} is null) or (${t.status} = 'approved' and ${t.reviewedAt} is not null and ${t.grantedRole} is not null)`),
})).enableRLS()

// Server-managed allowlist for Chrome extension identities that may receive an
// authentication handoff. Removing a client also revokes its outstanding grants.
export const extensionAuthClients = pgTable(
  'extension_auth_clients',
  {
    extensionId: text('extension_id').primaryKey(),
    redirectUri: text('redirect_uri').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    extensionIdCheck: check('extension_auth_clients_extension_id_check', sql`${t.extensionId} ~ '^[a-p]{32}$'`),
    redirectCheck: check(
      'extension_auth_clients_redirect_uri_check',
      sql`${t.redirectUri} = 'https://' || ${t.extensionId} || '.chromiumapp.org/crrt-auth'`,
    ),
  }),
).enableRLS()

// One-time, server-created authorization grants used to establish a separate
// Supabase session inside the Chrome extension. Raw codes, state values, PKCE
// verifiers, and sessions never enter this table.
export const extensionAuthHandoffs = pgTable(
  'extension_auth_handoffs',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    codeHash: text('code_hash').notNull(),
    stateHash: text('state_hash').notNull(),
    pkceChallenge: text('pkce_challenge').notNull(),
    userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
    extensionId: text('extension_id').notNull().references(() => extensionAuthClients.extensionId, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    codeHashUnique: uniqueIndex('extension_auth_handoffs_code_hash_unique').on(t.codeHash),
    expiresIdx: index('extension_auth_handoffs_expires_at_idx').on(t.expiresAt),
    cleanupIdx: index('extension_auth_handoffs_cleanup_idx').on(t.consumedAt, t.expiresAt),
    codeHashCheck: check('extension_auth_handoffs_code_hash_check', sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
    stateHashCheck: check('extension_auth_handoffs_state_hash_check', sql`${t.stateHash} ~ '^[0-9a-f]{64}$'`),
    pkceChallengeCheck: check('extension_auth_handoffs_pkce_challenge_check', sql`${t.pkceChallenge} ~ '^[A-Za-z0-9_-]{43}$'`),
    extensionIdCheck: check('extension_auth_handoffs_extension_id_check', sql`${t.extensionId} ~ '^[a-p]{32}$'`),
    redirectCheck: check(
      'extension_auth_handoffs_redirect_uri_check',
      sql`${t.redirectUri} = 'https://' || ${t.extensionId} || '.chromiumapp.org/crrt-auth'`,
    ),
    expiryCheck: check('extension_auth_handoffs_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
    maxLifetimeCheck: check(
      'extension_auth_handoffs_max_lifetime_check',
      sql`${t.expiresAt} <= ${t.createdAt} + interval '5 minutes'`,
    ),
    consumedCheck: check(
      'extension_auth_handoffs_consumed_at_check',
      sql`${t.consumedAt} is null or ${t.consumedAt} >= ${t.createdAt}`,
    ),
  }),
).enableRLS()

// Pairing secrets expire; the connection id is public and grants no access.
export const storybookConnections = pgTable('storybook_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  createdBy: uuid('created_by').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  client: jsonb('client'),
}, (t) => ({
  projectIdx: index('storybook_connections_project_idx').on(t.projectKey),
  hashCheck: check('storybook_connections_code_hash_check', sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
  lifetimeCheck: check('storybook_connections_lifetime_check', sql`${t.expiresAt} > ${t.createdAt} and ${t.expiresAt} <= ${t.createdAt} + interval '5 minutes'`),
})).enableRLS()

// Opaque widget credentials are hashed at rest. A conditional UPDATE consumes
// each handoff once; the resulting session never grants dashboard access.
export const widgetAuthSessions = pgTable('widget_auth_sessions', {
  codeHash: text('code_hash').primaryKey(),
  stateHash: text('state_hash').notNull(),
  pkceChallenge: text('pkce_challenge').notNull(),
  userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  origin: text('origin').notNull(),
  displayName: text('display_name').notNull(),
  handoffExpiresAt: timestamp('handoff_expires_at', { withTimezone: true }).notNull(),
  tokenHash: text('token_hash').unique(),
  storybookConnectionId: uuid('storybook_connection_id').references(() => storybookConnections.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}).enableRLS()

export const projectRepoConfigs = pgTable('project_repo_configs', {
  projectKey: text('project_key')
    .primaryKey()
    .references(() => projects.publicKey, { onDelete: 'cascade' }),
  repoUrl: text('repo_url'),
  githubOwner: text('github_owner'),
  githubRepo: text('github_repo'),
  githubInstallationId: text('github_installation_id'),
  githubConnectionVersion: integer('github_connection_version').notNull().default(0),
  localPath: text('local_path'),
  defaultBranch: text('default_branch').notNull().default('main'),
  installCommand: text('install_command'),
  devCommand: text('dev_command'),
  testCommand: text('test_command'),
  buildCommand: text('build_command'),
  agentInstructions: text('agent_instructions'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// OAuth credentials for native issue-tracker integrations. Tokens are always
// encrypted by the API before they reach this table; RLS keeps the rows hidden
// from the publishable Supabase client shipped in browser bundles.
export const projectIntegrations = pgTable(
  'project_integrations',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    accessTokenCiphertext: text('access_token_ciphertext').notNull(),
    refreshTokenCiphertext: text('refresh_token_ciphertext'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    grantedScopes: text('granted_scopes'),
    workspaceId: text('workspace_id').notNull(),
    workspaceName: text('workspace_name').notNull(),
    containerId: text('container_id'),
    containerName: text('container_name'),
    createdBy: uuid('created_by').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectProviderUnique: uniqueIndex('project_integrations_project_provider_unique').on(t.projectKey, t.provider),
    providerCheck: check('project_integrations_provider_check', sql`${t.provider} in ('linear', 'jira')`),
  }),
).enableRLS()

export const projectCommentEmailCooldowns = pgTable('project_comment_email_cooldowns', {
  projectKey: text('project_key')
    .primaryKey()
    .references(() => projects.publicKey, { onDelete: 'cascade' }),
  pendingCount: integer('pending_count').notNull().default(0),
  cooldownUntil: timestamp('cooldown_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// A bounded rolling-hour ledger, independent of comment deletion. Versioned
// compare-and-swap updates through Supabase serialize concurrent reservations.
export const extensionCommentLimits = pgTable('extension_comment_limits', {
  userId: uuid('user_id').primaryKey().references(() => authUsers.id, { onDelete: 'cascade' }),
  attempts: timestamp('attempts', { withTimezone: true }).array().notNull().default(sql`'{}'::timestamptz[]`),
  version: uuid('version').notNull().default(sql`gen_random_uuid()`),
}).enableRLS()

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    projectId: text('project_id'),
    source: text('source').notNull().default('widget'),
    visibility: text('visibility').notNull().default('shared'),
    createdByUserId: uuid('created_by_user_id').references(() => authUsers.id, { onDelete: 'cascade' }),
    url: text('url'),
    pageHostname: text('page_hostname'),
    x: doublePrecision('x'),
    y: doublePrecision('y'),
    element: text('element'),
    comment: text('comment'),
    status: text('status').default('pending'),
    implementationStatus: text('implementation_status').default('unassigned'),
    claimedByAgentId: text('claimed_by_agent_id'),
    createdBy: text('created_by').default('public'),
    imageUrl: text('image_url'),
    screenshotStoragePath: text('screenshot_storage_path'),
    authorName: text('author_name'),
    // 'element_point' (click-to-pin) or 'text_range' (anchored to selected text)
    targetType: text('target_type').default('element_point'),
    // TextRangeAnchor JSON for text_range comments; null means no anchor
    anchor: jsonb('anchor'),
    githubIssueNumber: integer('github_issue_number'),
    githubIssueUrl: text('github_issue_url'),
    githubIssueCreatedAt: timestamp('github_issue_created_at', { withTimezone: true }),
    githubIssueLeaseToken: uuid('github_issue_lease_token'),
    githubIssueLeaseExpiresAt: timestamp('github_issue_lease_expires_at', { withTimezone: true }),
    githubIssueUncertainAt: timestamp('github_issue_uncertain_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    projectCreatedIdx: index('comments_project_created_idx').on(t.projectId, t.createdAt.desc()),
    // Lets image clean-up page through the comments of a project that still show a public file.
    projectImageIdx: index('comments_project_image_idx').on(t.projectId, t.id).where(sql`${t.imageUrl} is not null`),
    projectUrlIdx: index('comments_project_url_idx').on(t.projectId, t.url, t.createdAt.desc()),
    projectStatusIdx: index('comments_project_status_idx').on(
      t.projectId,
      t.status,
      t.implementationStatus,
    ),
    extensionAuthorCreatedIdx: index('comments_extension_author_created_idx').on(
      t.createdByUserId,
      t.createdAt.desc(),
    ),
    extensionAuthorUrlIdx: index('comments_extension_author_url_idx').on(
      t.createdByUserId,
      t.url,
      t.createdAt.desc(),
    ),
    sourceCheck: check('comments_source_check', sql`${t.source} in ('widget', 'extension')`),
    visibilityCheck: check('comments_visibility_check', sql`${t.visibility} in ('shared', 'internal')`),
    extensionOwnershipCheck: check(
      'comments_extension_ownership_check',
      sql`${t.source} <> 'extension' or (${t.createdByUserId} is not null and ${t.pageHostname} is not null)`,
    ),
    githubIssueFieldsCheck: check(
      'comments_github_issue_fields_check',
      sql`(
        (${t.githubIssueNumber} is null and ${t.githubIssueUrl} is null and ${t.githubIssueCreatedAt} is null)
        or
        (${t.githubIssueNumber} > 0 and ${t.githubIssueUrl} is not null and ${t.githubIssueCreatedAt} is not null)
      )`,
    ),
    githubIssueLeaseCheck: check(
      'comments_github_issue_lease_check',
      sql`(
        (${t.githubIssueLeaseToken} is null and ${t.githubIssueLeaseExpiresAt} is null)
        or
        (${t.githubIssueLeaseToken} is not null and ${t.githubIssueLeaseExpiresAt} is not null)
      )`,
    ),
    githubIssueStateCheck: check(
      'comments_github_issue_state_check',
      sql`(
        (${t.githubIssueNumber} is null)
        or
        (${t.githubIssueLeaseToken} is null and ${t.githubIssueUncertainAt} is null)
      )`,
    ),
  }),
)

export const feedbackShares = pgTable(
  'feedback_shares',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.publicKey, { onDelete: 'cascade' }),
    scopeType: text('scope_type').notNull(),
    scopePageUrl: text('scope_page_url'),
    slug: text('slug').notNull().unique(),
    accessTokenHash: text('access_token_hash').notNull(),
    accessTokenCiphertext: text('access_token_ciphertext').notNull(),
    createdBy: text('created_by').notNull(),
    // Widget-created shares carry a durable actor/idempotency tuple. Legacy
    // dashboard and system shares leave these nullable during rollout.
    actorUserId: uuid('actor_user_id').references(() => authUsers.id, { onDelete: 'restrict' }),
    idempotencyKey: text('idempotency_key'),
    requestHash: text('request_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    scopeTypeCheck: check(
      'feedback_shares_scope_type_check',
      sql`${t.scopeType} in ('page', 'selection', 'project')`,
    ),
    oneProjectScopePerProject: uniqueIndex('feedback_shares_one_project_scope_per_project')
      .on(t.projectId)
      .where(sql`scope_type = 'project' and revoked_at is null`),
    widgetIdempotencyUnique: uniqueIndex('feedback_shares_widget_idempotency_unique')
      .on(t.projectId, t.actorUserId, t.idempotencyKey)
      .where(sql`${t.actorUserId} is not null and ${t.idempotencyKey} is not null`),
    widgetIdempotencyShapeCheck: check(
      'feedback_shares_widget_idempotency_shape_check',
      sql`(${t.actorUserId} is null and ${t.idempotencyKey} is null and ${t.requestHash} is null)
        or (${t.actorUserId} is not null and ${t.idempotencyKey} is not null and ${t.requestHash} is not null
          and ${t.idempotencyKey} ~ '^[A-Za-z0-9_-]{16,128}$'
          and ${t.requestHash} ~ '^[0-9a-f]{64}$')`,
    ),
  }),
)

export const feedbackShareItems = pgTable(
  'feedback_share_items',
  {
    shareId: uuid('share_id')
      .notNull()
      .references(() => feedbackShares.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.shareId, t.commentId] }),
  }),
)

export const feedbackEvents = pgTable(
  'feedback_events',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    shareId: uuid('share_id')
      .notNull()
      .references(() => feedbackShares.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'set null' }),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    shareIdIdx: index('feedback_events_share_id_idx').on(t.shareId, t.id),
  }),
)

export const agentPresence = pgTable(
  'agent_presence',
  {
    shareId: uuid('share_id')
      .notNull()
      .references(() => feedbackShares.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').notNull(),
    status: text('status').notNull(),
    summary: text('summary'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.shareId, t.agentId] }),
    shareSeenIdx: index('agent_presence_share_seen_idx').on(t.shareId, t.lastSeenAt.desc()),
  }),
)

// In-app notification feed. user_id references auth.users(id); the FK is
// added by hand in the migration SQL (same pattern as projectMembers).
// RLS + supabase_realtime publication also configured by hand in that
// migration so the dashboard can subscribe with the anon key.
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userCreatedIdx: index('notifications_user_created_idx').on(t.userId, t.createdAt.desc()),
    unreadCommentActivityProjectIdx: uniqueIndex('notifications_unread_comment_activity_project_idx')
      .on(t.userId, sql`((payload->>'projectKey'))`)
      .where(sql`${t.kind} = 'comment.activity' and ${t.readAt} is null`),
    accessRequestAttemptIdx: uniqueIndex('notifications_access_request_attempt_idx')
      .on(t.userId, sql`((payload->>'requestId'))`, sql`((payload->>'attempt'))`)
      .where(sql`${t.kind} = 'project.access_requested'`),
    kindCheck: check(
      'notifications_kind_check',
      sql`${t.kind} in ('invite.received', 'invite.accepted', 'invite.declined', 'comment.activity', 'project.access_requested') and (${t.kind} not in ('comment.activity', 'project.access_requested') or nullif(btrim(${t.payload}->>'projectKey'), '') is not null)`,
    ),
  }),
)

export const feedbackOperationKeys = pgTable(
  'feedback_operation_keys',
  {
    shareId: uuid('share_id')
      .notNull()
      .references(() => feedbackShares.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    feedbackEventId: bigint('feedback_event_id', { mode: 'bigint' }).references(
      () => feedbackEvents.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.shareId, t.agentId, t.idempotencyKey] }),
  }),
)

// Durable Product Audit state. Runtime access is service-role-only; API
// handlers authenticate project members or verify an anonymous capability
// before reading or mutating these deny-all-RLS tables.
export const auditRuns = pgTable(
  'audit_runs',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    projectKey: text('project_key').references(() => projects.publicKey, { onDelete: 'cascade' }),
    creatorUserId: uuid('creator_user_id'),
    ownerKind: text('owner_kind').notNull(),
    startIdempotencyKey: text('start_idempotency_key').notNull(),
    capabilityTokenHash: text('capability_token_hash'),
    anonymousSessionHash: text('anonymous_session_hash'),
    anonymousIpHash: text('anonymous_ip_hash'),
    inputUrl: text('input_url').notNull(),
    normalizedUrl: text('normalized_url').notNull(),
    mode: text('mode').notNull().default('live'),
    status: text('status').notNull().default('queued'),
    currentStage: text('current_stage').notNull().default('queued'),
    workflowRunId: text('workflow_run_id').unique(),
    budgets: jsonb('budgets').notNull().default(sql`'{}'::jsonb`),
    coverage: jsonb('coverage').notNull().default(sql`'{}'::jsonb`),
    unavailableSources: text('unavailable_sources').array().notNull().default(sql`'{}'`),
    sourceSnapshot: jsonb('source_snapshot').notNull().default(sql`'{}'::jsonb`),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    stageLeaseToken: uuid('stage_lease_token'),
    stageLeaseExpiresAt: timestamp('stage_lease_expires_at', { withTimezone: true }),
    retryNotBefore: timestamp('retry_not_before', { withTimezone: true }),
    stageAttempt: integer('stage_attempt').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectCreatedIdx: index('audit_runs_project_created_idx').on(t.projectKey, t.createdAt.desc()),
    anonymousSessionCreatedIdx: index('audit_runs_anonymous_session_created_idx')
      .on(t.anonymousSessionHash, t.createdAt.desc()),
    anonymousIpCreatedIdx: index('audit_runs_anonymous_ip_created_idx')
      .on(t.anonymousIpHash, t.createdAt.desc()),
    statusUpdatedIdx: index('audit_runs_status_updated_idx').on(t.status, t.updatedAt),
    expiresIdx: index('audit_runs_expires_idx').on(t.expiresAt),
    projectStartUnique: uniqueIndex('audit_runs_project_start_unique')
      .on(t.creatorUserId, t.startIdempotencyKey)
      .where(sql`${t.ownerKind} = 'project'`),
    anonymousStartUnique: uniqueIndex('audit_runs_anonymous_start_unique')
      .on(t.anonymousSessionHash, t.startIdempotencyKey)
      .where(sql`${t.ownerKind} = 'anonymous'`),
    ownerKindCheck: check(
      'audit_runs_owner_kind_check',
      sql`${t.ownerKind} in ('anonymous', 'project')`,
    ),
    ownerShapeCheck: check(
      'audit_runs_owner_shape_check',
      sql`(
        (${t.ownerKind} = 'project' and ${t.projectKey} is not null and ${t.creatorUserId} is not null)
        or
        (${t.ownerKind} = 'anonymous' and ${t.projectKey} is null and ${t.creatorUserId} is null
          and ${t.capabilityTokenHash} is not null and ${t.anonymousSessionHash} is not null
          and ${t.anonymousIpHash} is not null and ${t.expiresAt} is not null)
      )`,
    ),
    modeCheck: check('audit_runs_mode_check', sql`${t.mode} in ('local-fixture', 'live')`),
    statusCheck: check(
      'audit_runs_status_check',
      sql`${t.status} in ('queued', 'running', 'completed', 'partial', 'failed', 'cancelled')`,
    ),
    stageCheck: check(
      'audit_runs_stage_check',
      sql`${t.currentStage} in ('queued', 'explorer', 'critic', 'verifier', 'completed', 'failed', 'cancelled')`,
    ),
    leaseShapeCheck: check(
      'audit_runs_lease_shape_check',
      sql`(${t.stageLeaseToken} is null) = (${t.stageLeaseExpiresAt} is null)`,
    ),
  }),
).enableRLS()

// One durable result per feedback item and provider prevents normal retries
// from creating duplicate work in external trackers.
export const commentExternalWork = pgTable(
  'comment_external_work',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    projectId: text('project_id').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
    commentId: uuid('comment_id').notNull().references(() => comments.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    state: text('state').notNull().default('creating'),
    workspaceId: text('workspace_id'),
    containerId: text('container_id'),
    externalId: text('external_id'),
    externalKey: text('external_key'),
    externalUrl: text('external_url'),
    leaseToken: uuid('lease_token').notNull(),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }).notNull(),
    uncertainAt: timestamp('uncertain_at', { withTimezone: true }),
    lifecycleStatus: text('lifecycle_status').notNull().default('active'),
    syncLeaseToken: uuid('sync_lease_token'),
    syncLeaseExpiresAt: timestamp('sync_lease_expires_at', { withTimezone: true }),
    lastSyncError: text('last_sync_error'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    commentProviderUnique: uniqueIndex('comment_external_work_comment_provider_unique').on(t.commentId, t.provider),
    projectCreatedIdx: index('comment_external_work_project_created_idx').on(t.projectId, t.createdAt.desc()),
    providerCheck: check('comment_external_work_provider_check', sql`${t.provider} in ('github', 'linear', 'jira')`),
    stateCheck: check('comment_external_work_state_check', sql`${t.state} in ('creating', 'created')`),
    lifecycleCheck: check(
      'comment_external_work_lifecycle_check',
      sql`${t.lifecycleStatus} in ('active', 'closing', 'closed', 'failed', 'blocked')`,
    ),
    lifecycleLeaseCheck: check(
      'comment_external_work_lifecycle_lease_check',
      sql`(
        (${t.lifecycleStatus} = 'closing' and ${t.syncLeaseToken} is not null and ${t.syncLeaseExpiresAt} is not null)
        or
        (${t.lifecycleStatus} <> 'closing' and ${t.syncLeaseToken} is null and ${t.syncLeaseExpiresAt} is null)
      )`,
    ),
    creationLifecycleCheck: check(
      'comment_external_work_creation_lifecycle_check',
      sql`${t.state} = 'created' or ${t.lifecycleStatus} = 'active'`,
    ),
    closedAtCheck: check(
      'comment_external_work_closed_at_check',
      sql`(${t.lifecycleStatus} = 'closed') = (${t.closedAt} is not null)`,
    ),
    resultCheck: check('comment_external_work_result_check', sql`(
      (${t.state} = 'creating' and ${t.externalId} is null and ${t.externalKey} is null and ${t.externalUrl} is null)
      or
      (${t.state} = 'created' and ${t.externalId} is not null and ${t.externalKey} is not null and ${t.externalUrl} is not null)
    )`),
  }),
).enableRLS()

export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    auditId: uuid('audit_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    stage: text('stage'),
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    auditSequenceIdx: index('audit_events_audit_sequence_idx').on(t.auditId, t.id),
    idempotencyUnique: uniqueIndex('audit_events_idempotency_unique').on(t.auditId, t.idempotencyKey),
    eventTypeCheck: check(
      'audit_events_type_check',
      sql`${t.eventType} in (
        'audit.queued', 'audit.stage.started', 'audit.stage.rate_limited', 'audit.evidence.captured',
        'audit.stage.completed', 'audit.coverage.partial', 'audit.finding.verified',
        'audit.completed', 'audit.failed', 'audit.cancelled'
      )`,
    ),
    actorTypeCheck: check(
      'audit_events_actor_type_check',
      sql`${t.actorType} in ('system', 'explorer', 'critic', 'verifier', 'user')`,
    ),
  }),
).enableRLS()

export const auditEvidence = pgTable(
  'audit_evidence',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    auditId: uuid('audit_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
    evidenceKey: text('evidence_key').notNull(),
    source: text('source').notNull(),
    signalKey: text('signal_key').notNull(),
    kind: text('kind').notNull(),
    route: text('route').notNull(),
    element: text('element'),
    observation: text('observation').notNull(),
    confidence: doublePrecision('confidence').notNull(),
    direct: boolean('direct').notNull(),
    provenance: jsonb('provenance').notNull().default(sql`'{}'::jsonb`),
    artifact: jsonb('artifact'),
    capture: jsonb('capture').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    auditEvidenceUnique: uniqueIndex('audit_evidence_audit_key_unique').on(t.auditId, t.evidenceKey),
    auditCreatedIdx: index('audit_evidence_audit_created_idx').on(t.auditId, t.createdAt),
    sourceCheck: check(
      'audit_evidence_source_check',
      sql`${t.source} in ('customer-rule', 'design-system', 'repository', 'url', 'heuristic')`,
    ),
    confidenceCheck: check(
      'audit_evidence_confidence_check',
      sql`${t.confidence} >= 0 and ${t.confidence} <= 1`,
    ),
  }),
).enableRLS()

export const auditCandidates = pgTable(
  'audit_candidates',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    auditId: uuid('audit_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
    candidateKey: text('candidate_key').notNull(),
    payload: jsonb('payload').notNull(),
    decision: text('decision').notNull().default('pending'),
    rejectionReason: text('rejection_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    auditCandidateUnique: uniqueIndex('audit_candidates_audit_key_unique').on(t.auditId, t.candidateKey),
    auditCreatedIdx: index('audit_candidates_audit_created_idx').on(t.auditId, t.createdAt),
    decisionCheck: check(
      'audit_candidates_decision_check',
      sql`${t.decision} in ('pending', 'admitted', 'rejected', 'merged')`,
    ),
  }),
).enableRLS()

export const auditFindings = pgTable(
  'audit_findings',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    auditId: uuid('audit_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
    findingKey: text('finding_key').notNull(),
    rank: integer('rank').notNull(),
    status: text('status').notNull().default('open'),
    admittedBy: text('admitted_by').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    auditFindingUnique: uniqueIndex('audit_findings_audit_key_unique').on(t.auditId, t.findingKey),
    auditRankUnique: uniqueIndex('audit_findings_audit_rank_unique').on(t.auditId, t.rank),
    rankCheck: check('audit_findings_rank_check', sql`${t.rank} between 1 and 5`),
    statusCheck: check('audit_findings_status_check', sql`${t.status} = 'open'`),
    admittedByCheck: check(
      'audit_findings_admitted_by_check',
      sql`${t.admittedBy} in ('direct-evidence', 'independent-signals')`,
    ),
  }),
).enableRLS()

export const auditRateLimitWindows = pgTable(
  'audit_rate_limit_windows',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    identityKind: text('identity_kind').notNull(),
    identityHash: text('identity_hash').notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull().defaultNow(),
    requestCount: integer('request_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    identityUnique: uniqueIndex('audit_rate_limit_windows_identity_unique')
      .on(t.identityKind, t.identityHash),
    windowIdx: index('audit_rate_limit_windows_window_idx').on(t.windowStartedAt),
    identityKindCheck: check(
      'audit_rate_limit_windows_identity_kind_check',
      sql`${t.identityKind} in ('session', 'ip')`,
    ),
    requestCountCheck: check(
      'audit_rate_limit_windows_request_count_check',
      sql`${t.requestCount} >= 0`,
    ),
  }),
).enableRLS()

// Service-role-only projections used by the super-admin API. securityInvoker
// preserves the underlying tables' deny-all RLS for browser-visible roles.
export const adminUserMetrics = pgView('admin_user_metrics', {
  userId: uuid('user_id'),
  adminProjectCount: bigint('admin_project_count', { mode: 'number' }),
  memberProjectCount: bigint('member_project_count', { mode: 'number' }),
  superAdmin: boolean('super_admin'),
})
  .with({ securityInvoker: true })
  .as(sql`
    with user_ids as (
      select user_id from ${projectMembers}
      union
      select user_id from ${superAdmins}
    )
    select u.user_id,
      count(pm.project_key) filter (where pm.role = 'admin')::bigint as admin_project_count,
      count(pm.project_key) filter (where pm.role = 'member')::bigint as member_project_count,
      (sa.user_id is not null) as super_admin
    from user_ids u
    left join ${projectMembers} pm on pm.user_id = u.user_id
    left join ${superAdmins} sa on sa.user_id = u.user_id
    group by u.user_id, sa.user_id
  `)

export const adminProjectMetrics = pgView('admin_project_metrics', {
  publicKey: text('public_key'),
  name: text('name'),
  claimable: boolean('claimable'),
  createdAt: timestamp('created_at', { withTimezone: true }),
  commentCount: bigint('comment_count', { mode: 'number' }),
  pendingCommentCount: bigint('pending_comment_count', { mode: 'number' }),
  acceptedCommentCount: bigint('accepted_comment_count', { mode: 'number' }),
  rejectedCommentCount: bigint('rejected_comment_count', { mode: 'number' }),
  unassignedCommentCount: bigint('unassigned_comment_count', { mode: 'number' }),
  claimedCommentCount: bigint('claimed_comment_count', { mode: 'number' }),
  inProgressCommentCount: bigint('in_progress_comment_count', { mode: 'number' }),
  blockedCommentCount: bigint('blocked_comment_count', { mode: 'number' }),
  readyForTestingCommentCount: bigint('ready_for_testing_comment_count', { mode: 'number' }),
  doneCommentCount: bigint('done_comment_count', { mode: 'number' }),
  feedbackShareCount: bigint('feedback_share_count', { mode: 'number' }),
  commentedUrlCount: bigint('commented_url_count', { mode: 'number' }),
  firstCommentAt: timestamp('first_comment_at', { withTimezone: true }),
  lastCommentAt: timestamp('last_comment_at', { withTimezone: true }),
})
  .with({ securityInvoker: true })
  .as(sql`
    with comment_metrics as (
      select project_id,
        count(*)::bigint as comment_count,
        count(*) filter (where status is null or status not in ('approved', 'accepted', 'rejected'))::bigint as pending_comment_count,
        count(*) filter (where status in ('approved', 'accepted'))::bigint as accepted_comment_count,
        count(*) filter (where status = 'rejected')::bigint as rejected_comment_count,
        count(*) filter (where implementation_status is null or implementation_status = 'unassigned')::bigint as unassigned_comment_count,
        count(*) filter (where implementation_status = 'claimed')::bigint as claimed_comment_count,
        count(*) filter (where implementation_status = 'in_progress')::bigint as in_progress_comment_count,
        count(*) filter (where implementation_status = 'blocked')::bigint as blocked_comment_count,
        count(*) filter (where implementation_status = 'ready_for_testing')::bigint as ready_for_testing_comment_count,
        count(*) filter (where implementation_status = 'done')::bigint as done_comment_count,
        count(distinct url)::bigint as commented_url_count,
        min(created_at) as first_comment_at,
        max(created_at) as last_comment_at
      from ${comments}
      group by project_id
    ), share_metrics as (
      select project_id, count(*)::bigint as feedback_share_count
      from ${feedbackShares}
      group by project_id
    )
    select p.public_key, p.name, p.claimable, p.created_at,
      cm.comment_count, cm.pending_comment_count, cm.accepted_comment_count,
      cm.rejected_comment_count, cm.unassigned_comment_count,
      cm.claimed_comment_count, cm.in_progress_comment_count,
      cm.blocked_comment_count, cm.ready_for_testing_comment_count,
      cm.done_comment_count,
      coalesce(sm.feedback_share_count, 0)::bigint as feedback_share_count,
      cm.commented_url_count, cm.first_comment_at, cm.last_comment_at
    from ${projects} p
    join comment_metrics cm on cm.project_id = p.public_key
    left join share_metrics sm on sm.project_id = p.public_key
  `)

// Server-only outbox. Each immutable body is a private Resend batch; never expose
// recipient addresses or email content through an authenticated/anon RLS policy.
export const commentEmailBatches = pgTable('comment_email_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  deliveryId: uuid('delivery_id').notNull(),
  batchIndex: integer('batch_index').notNull(),
  body: text('body').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  leaseToken: uuid('lease_token'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  deliveryBatchUnique: uniqueIndex('comment_email_batches_delivery_batch_unique').on(t.deliveryId, t.batchIndex),
  dueIdx: index('comment_email_batches_due_idx').on(t.status, t.nextAttemptAt),
  statusCheck: check('comment_email_batches_status_check', sql`${t.status} in ('pending', 'sent', 'failed')`),
})).enableRLS()

// One billing account per authenticated owner; future limits resolve project
// ownership at request time. No paid entitlement enforcement in billing v1.
export const billingAccounts = pgTable('billing_accounts', {
  userId: uuid('user_id').primaryKey().references(() => authUsers.id, { onDelete: 'restrict' }),
  customerId: text('customer_id').unique(),
  subscriptionId: text('subscription_id').unique(),
  subscriptionStatus: text('subscription_status'),
  priceId: text('price_id'),
  plan: text('plan'),
  trialUsed: boolean('trial_used').notNull().default(false),
  // Permanent record of early users; never cleared. Grants come from included_pro.
  isLegacy: boolean('is_legacy').notNull().default(false),
  // Why the account has Cloud Pro without a Stripe subscription; null when it pays normally.
  includedPro: text('included_pro'),
  periodStart: timestamp('period_start', { withTimezone: true }),
  graceUntil: timestamp('grace_until', { withTimezone: true }),
  periodEnd: timestamp('period_end', { withTimezone: true }),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  checkoutAttempt: uuid('checkout_attempt').notNull().default(sql`gen_random_uuid()`),
  checkoutSessionId: text('checkout_session_id'),
  checkoutPayload: jsonb('checkout_payload'),
  lockToken: uuid('lock_token'),
  lockExpiresAt: timestamp('lock_expires_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  includedPro: check('billing_accounts_included_pro', sql`${t.includedPro} in ('early_access','appsumo')`),
  // Ending early access is a deliberate migration: drop this check first.
  legacyIncludedPro: check('billing_accounts_legacy_included_pro', sql`not ${t.isLegacy} or ${t.includedPro} is not null`),
})).enableRLS()

// AppSumo lifetime deals. Every code from the AppSumo CSV is preloaded; a code
// is redeemed once, and each user can hold one. Redemption sets
// billing_accounts.included_pro='appsumo'.
export const appsumoCodes = pgTable('appsumo_codes', {
  code: text('code').primaryKey(),
  redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
  redeemedByUserId: uuid('redeemed_by_user_id').references(() => authUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  oneCodePerUser: uniqueIndex('appsumo_codes_one_per_user').on(t.redeemedByUserId).where(sql`${t.redeemedByUserId} is not null`),
  codeShape: check('appsumo_codes_code', sql`length(${t.code}) between 1 and 128 AND ${t.code}=btrim(${t.code})`),
  redemption: check('appsumo_codes_redemption', sql`${t.redeemedByUserId} is null or ${t.redeemedAt} is not null`),
})).enableRLS()

// Failed redemption attempts, used only to slow down code guessing per user.
export const appsumoRedemptionAttempts = pgTable('appsumo_redemption_attempts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  recent: index('appsumo_redemption_attempts_recent').on(t.userId, t.createdAt),
})).enableRLS()

export const billingWebhookEvents = pgTable('billing_webhook_events', {
  eventId: text('event_id').primaryKey(),
  eventType: text('event_type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
}).enableRLS()

// The dashboard's workspace name. There is no org model, so each user has one.
export const workspaces = pgTable('workspaces', {
  userId: uuid('user_id').primaryKey().references(() => authUsers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  nameLength: check('workspaces_name_length', sql`length(${t.name}) between 1 and 60`),
})).enableRLS()

// Brain rules agents read before working. A null project_key makes the rule
// workspace-wide: it applies to every project the owner owns.
export const brainRules = pgTable('brain_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  projectKey: text('project_key').references(() => projects.publicKey, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  body: text('body').notNull(),
  authorUserId: uuid('author_user_id').references(() => authUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  owner: index('brain_rules_owner').on(t.ownerUserId),
  project: index('brain_rules_project').on(t.projectKey),
  titleLength: check('brain_rules_title_length', sql`length(${t.title}) between 1 and 120`),
  bodyLength: check('brain_rules_body_length', sql`length(${t.body}) between 1 and 4000`),
})).enableRLS()

// Next steps group Ready for Agent comments on the same page and element.
// sync_next_steps (below) maintains them; a project has one non-done step per group.
export const nextSteps = pgTable('next_steps', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  groupKey: text('group_key').notNull(),
  title: text('title').notNull(),
  tag: text('tag').notNull(),
  status: text('status').notNull().default('open'),
  conflictRuleId: uuid('conflict_rule_id').references(() => brainRules.id, { onDelete: 'set null' }),
  conflictQuestion: text('conflict_question'),
  conflictDecision: text('conflict_decision'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (t) => ({
  project: index('next_steps_project').on(t.projectKey),
  openGroup: uniqueIndex('next_steps_open_group').on(t.projectKey, t.groupKey).where(sql`${t.status} <> 'done'`),
  statusCheck: check('next_steps_status_check', sql`${t.status} in ('open', 'paused', 'done')`),
  decisionCheck: check('next_steps_conflict_decision_check', sql`${t.conflictDecision} in ('keep_rule', 'update_rule')`),
})).enableRLS()

export const nextStepComments = pgTable('next_step_comments', {
  nextStepId: uuid('next_step_id').notNull().references(() => nextSteps.id, { onDelete: 'cascade' }),
  commentId: uuid('comment_id').notNull().references(() => comments.id, { onDelete: 'cascade' }),
}, (t) => ({
  pk: primaryKey({ columns: [t.nextStepId, t.commentId] }),
  comment: index('next_step_comments_comment').on(t.commentId),
})).enableRLS()

// Brain rules an agent followed when completing a step.
export const nextStepRuleCitations = pgTable('next_step_rule_citations', {
  nextStepId: uuid('next_step_id').notNull().references(() => nextSteps.id, { onDelete: 'cascade' }),
  ruleId: uuid('rule_id').notNull().references(() => brainRules.id, { onDelete: 'cascade' }),
  agentId: text('agent_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.nextStepId, t.ruleId] }),
  rule: index('next_step_rule_citations_rule').on(t.ruleId),
})).enableRLS()

// Direct send: a terminal listening through the CRRT MCP receives the comments
// a project member sends it. Only the service role can read or write the queue.
export const agentListeners = pgTable('agent_listeners', {
  id: uuid('id').primaryKey(),
  connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  repoUrl: text('repo_url').notNull(),
  senderIds: uuid('sender_ids').array().notNull(),
  stopped: boolean('stopped').notNull().default(false),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  project: index('agent_listeners_project').on(t.projectKey),
  connection: index('agent_listeners_connection').on(t.connectionId),
  shape: check('agent_listeners_shape', sql`length(${t.label}) between 1 and 80 and length(${t.repoUrl}) between 1 and 500 and cardinality(${t.senderIds}) between 1 and 50`),
})).enableRLS()

export const agentDispatches = pgTable('agent_dispatches', {
  id: uuid('id').primaryKey().defaultRandom(),
  listenerId: uuid('listener_id').notNull().references(() => agentListeners.id, { onDelete: 'cascade' }),
  projectKey: text('project_key').notNull().references(() => projects.publicKey, { onDelete: 'cascade' }),
  commentId: uuid('comment_id').notNull().references(() => comments.id, { onDelete: 'cascade' }),
  senderId: uuid('sender_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  requestKey: uuid('request_key').notNull(),
  requestHash: text('request_hash').notNull(),
  contentHash: text('content_hash').notNull(),
  state: text('state').notNull().default('queued'),
  workId: uuid('work_id').references(() => feedbackShares.id, { onDelete: 'cascade' }),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  receivedAt: timestamp('received_at', { withTimezone: true }),
}, (t) => ({
  retry: uniqueIndex('agent_dispatches_retry').on(t.senderId, t.requestKey),
  active: uniqueIndex('agent_dispatches_active_comment').on(t.commentId).where(sql`${t.state} in ('queued','received')`),
  work: uniqueIndex('agent_dispatches_work').on(t.workId),
  queue: index('agent_dispatches_queue').on(t.listenerId, t.createdAt),
  projectRecent: index('agent_dispatches_project').on(t.projectKey, t.createdAt),
  shape: check('agent_dispatches_shape', sql`${t.state} in ('queued','received','completed','cancelled') and (${t.state} <> 'received' or ${t.workId} is not null)`),
})).enableRLS()

// Drizzle does not model functions/triggers or the historical realtime policy.
// Keep their source here alongside the columns they protect; migration 0031
// includes this SQL after its generated column additions.
export const projectPrivacyGuardsSql = `
CREATE FUNCTION public.project_feedback_allowed(p_project text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.projects p JOIN public.project_members m ON m.project_key = p.public_key
    WHERE p.public_key = p_project AND m.user_id = auth.uid()
      AND (NOT p.widget_private OR p.feedback_access <> 'admins' OR m.role = 'admin' OR m.is_owner)
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.project_feedback_allowed(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.project_feedback_allowed(text) TO authenticated, service_role;
--> statement-breakpoint
ALTER POLICY notifications_select_own ON public.notifications
USING (auth.uid() = user_id AND (kind <> 'comment.activity' OR public.project_feedback_allowed(payload->>'projectKey')));
--> statement-breakpoint
CREATE FUNCTION public.guard_private_widget_comment()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_private boolean;
BEGIN
  IF NEW.source = 'widget' AND NEW.created_by = 'public' AND NEW.created_by_user_id IS NULL THEN
    SELECT p.widget_private INTO v_private FROM public.projects p WHERE p.public_key = NEW.project_id FOR SHARE;
    IF v_private THEN RAISE EXCEPTION 'private_feedback_login_required'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_private_widget_comment BEFORE INSERT ON public.comments
FOR EACH ROW EXECUTE FUNCTION public.guard_private_widget_comment();
--> statement-breakpoint
CREATE FUNCTION public.guard_private_feedback_notification()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_private boolean; v_access text;
BEGIN
  IF NEW.kind = 'comment.activity' THEN
    SELECT p.widget_private, p.feedback_access INTO v_private, v_access
      FROM public.projects p WHERE p.public_key = NEW.payload->>'projectKey' FOR SHARE;
    IF v_private AND v_access = 'admins' AND NOT EXISTS (
      SELECT 1 FROM public.project_members m WHERE m.project_key = NEW.payload->>'projectKey'
        AND m.user_id = NEW.user_id AND (m.role = 'admin' OR m.is_owner)
    ) THEN RETURN NULL; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_private_feedback_notification BEFORE INSERT OR UPDATE OF payload ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.guard_private_feedback_notification();
--> statement-breakpoint
-- Acquire the project lock before the existing RPC takes notification-row
-- locks, matching the settings cleanup order and avoiding deadlocks.
--> statement-breakpoint
ALTER FUNCTION public.create_or_increment_comment_activity_notification(uuid, text, text, uuid, text, text)
RENAME TO create_or_increment_comment_activity_notification_unchecked;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.create_or_increment_comment_activity_notification_unchecked(uuid, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.create_or_increment_comment_activity_notification_unchecked(uuid, text, text, uuid, text, text) TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.create_or_increment_comment_activity_notification(
  p_user_id uuid, p_project_key text, p_project_name text, p_comment_id uuid, p_author_name text, p_page_url text
) RETURNS TABLE(id uuid, user_id uuid, kind text, payload jsonb, read_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project_key FOR SHARE;
  RETURN QUERY SELECT * FROM public.create_or_increment_comment_activity_notification_unchecked(
    p_user_id, p_project_key, p_project_name, p_comment_id, p_author_name, p_page_url
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.create_or_increment_comment_activity_notification(uuid, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.create_or_increment_comment_activity_notification(uuid, text, text, uuid, text, text) TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.cleanup_restricted_project_feedback()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.widget_private AND NEW.feedback_access = 'admins' THEN
    DELETE FROM public.notifications n WHERE n.kind = 'comment.activity' AND n.payload->>'projectKey' = NEW.public_key
      AND NOT EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key = NEW.public_key
        AND m.user_id = n.user_id AND (m.role = 'admin' OR m.is_owner));
    UPDATE public.comment_email_batches b SET status = 'failed', last_error = 'project_privacy_changed'
      WHERE b.status = 'pending' AND EXISTS (SELECT 1 FROM public.comments c
        WHERE c.id = b.delivery_id AND c.project_id = NEW.public_key);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cleanup_restricted_project_feedback AFTER UPDATE OF widget_private, feedback_access ON public.projects
FOR EACH ROW EXECUTE FUNCTION public.cleanup_restricted_project_feedback();
--> statement-breakpoint
CREATE FUNCTION public.read_public_comments(p_project text, p_page_url text DEFAULT NULL)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_private boolean;
BEGIN
  SELECT p.widget_private INTO v_private FROM public.projects p WHERE p.public_key = p_project FOR SHARE;
  IF v_private THEN RAISE EXCEPTION 'private_feedback_login_required'; END IF;
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.project_id = p_project AND c.visibility = 'shared'
    AND (p_page_url IS NULL OR c.url = p_page_url) ORDER BY c.created_at DESC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_public_comments(text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.read_public_comments(text, text) TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.mutate_public_comment(p_project text, p_comment uuid, p_status text DEFAULT NULL, p_delete boolean DEFAULT false)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_private boolean;
BEGIN
  SELECT p.widget_private INTO v_private FROM public.projects p WHERE p.public_key = p_project FOR SHARE;
  IF v_private THEN RAISE EXCEPTION 'private_feedback_login_required'; END IF;
  IF NOT p_delete AND (p_status IS NULL OR p_status NOT IN ('pending', 'approved', 'rejected')) THEN
    RAISE EXCEPTION 'invalid_review_status';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project, 0));
  PERFORM 1 FROM public.comments c WHERE c.id = p_comment AND c.project_id = p_project
    AND c.visibility = 'shared' AND c.created_by_user_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_delete THEN
    RETURN QUERY DELETE FROM public.comments c WHERE c.id = p_comment AND c.project_id = p_project RETURNING c.*;
  ELSE
    RETURN QUERY SELECT * FROM public.update_comment_review_status(p_comment, p_project, p_status);
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mutate_public_comment(text, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.mutate_public_comment(text, uuid, text, boolean) TO service_role;
--> statement-breakpoint
-- A claimed delivery owns a durable fence until its worker checkpoints. A
-- crashed worker is reclaimed by the existing lease/retry mechanism; privacy
-- never silently expires this fence underneath a paused sender.
CREATE FUNCTION public.claim_comment_email_batch(p_id uuid, p_attempts integer, p_next_attempt timestamptz, p_token uuid, p_lease_until timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_project text; v_comment uuid;
BEGIN
  SELECT c.project_id, c.id INTO v_project, v_comment FROM public.comment_email_batches b
    JOIN public.comments c ON c.id = b.delivery_id WHERE b.id = p_id;
  PERFORM 1 FROM public.projects p WHERE p.public_key = v_project FOR SHARE;
  PERFORM 1 FROM public.comments c WHERE c.id = v_comment FOR SHARE;
  IF NOT FOUND THEN
    UPDATE public.comment_email_batches b SET status = 'failed', lease_token = NULL, last_error = 'comment_removed'
      WHERE b.id = p_id AND b.status = 'pending' AND b.attempts = p_attempts AND b.next_attempt_at = p_next_attempt;
    RETURN false;
  END IF;
  UPDATE public.comment_email_batches b SET lease_token = p_token, attempts = b.attempts + 1, next_attempt_at = p_lease_until
    WHERE b.id = p_id AND b.status = 'pending' AND b.attempts = p_attempts AND b.next_attempt_at = p_next_attempt;
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.claim_comment_email_batch(uuid, integer, timestamptz, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.claim_comment_email_batch(uuid, integer, timestamptz, uuid, timestamptz) TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.fence_project_privacy_delivery()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.widget_private AND NEW.feedback_access = 'admins' AND EXISTS (
    SELECT 1 FROM public.comment_email_batches b JOIN public.comments c ON c.id = b.delivery_id
    WHERE c.project_id = NEW.public_key AND b.status = 'pending' AND b.lease_token IS NOT NULL
  ) THEN RAISE EXCEPTION 'feedback_delivery_in_progress'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fence_project_privacy_delivery BEFORE UPDATE OF widget_private, feedback_access ON public.projects
FOR EACH ROW EXECUTE FUNCTION public.fence_project_privacy_delivery();
--> statement-breakpoint
-- Preserve the delivery-to-project association while a sender holds its fence.
CREATE FUNCTION public.fence_comment_delivery_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.comment_email_batches b WHERE b.delivery_id = OLD.id
    AND b.status = 'pending' AND b.lease_token IS NOT NULL) THEN RAISE EXCEPTION 'feedback_delivery_in_progress'; END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fence_comment_delivery_delete BEFORE DELETE ON public.comments
FOR EACH ROW EXECUTE FUNCTION public.fence_comment_delivery_delete();
`


// Review hardening is installed by migration 0032; keep 0031 immutable.
export const projectPrivacyReviewSql = `
CREATE OR REPLACE FUNCTION public.project_feedback_allowed(p_project text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.projects p JOIN public.project_members m ON m.project_key = p.public_key
    WHERE p.public_key = p_project AND m.user_id = auth.uid()
      AND (NOT p.widget_private OR p.feedback_access = 'team'
        OR (p.feedback_access = 'admins' AND (m.role = 'admin' OR m.is_owner)))
  );
$$;
--> statement-breakpoint
-- Project-first locking matches email claims and privacy commits. Preserve the
-- existing RPC authorization/owner protections behind service-only wrappers.
ALTER FUNCTION public.change_project_member_role(text, uuid, uuid, text) RENAME TO change_project_member_role_unfenced;
--> statement-breakpoint
ALTER FUNCTION public.remove_project_member(text, uuid, uuid) RENAME TO remove_project_member_unfenced;
--> statement-breakpoint
CREATE FUNCTION public.change_project_member_role(p_project_key text, p_actor_user_id uuid, p_target_user_id uuid, p_role text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project_key FOR UPDATE;
  RETURN public.change_project_member_role_unfenced(p_project_key, p_actor_user_id, p_target_user_id, p_role);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.remove_project_member(p_project_key text, p_actor_user_id uuid, p_target_user_id uuid)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project_key FOR UPDATE;
  RETURN public.remove_project_member_unfenced(p_project_key, p_actor_user_id, p_target_user_id);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.fence_project_member_delivery()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- A direct/cascade write already holds a member row. Never wait here for a
  -- project held by a member-management RPC: that RPC may need this same row.
  BEGIN
    PERFORM 1 FROM public.projects p WHERE p.public_key = OLD.project_key FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'project_membership_busy' USING ERRCODE = '55P03';
  END;
  IF public.tracker_dispatch_pending(OLD.project_key) THEN RAISE EXCEPTION 'tracker_dispatch_in_progress'; END IF;
  IF EXISTS (SELECT 1 FROM public.comment_email_batches b JOIN public.comments c ON c.id = b.delivery_id
    WHERE c.project_id = OLD.project_key AND b.status = 'pending' AND b.lease_token IS NOT NULL
  ) THEN RAISE EXCEPTION 'feedback_delivery_in_progress'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fence_project_member_delivery BEFORE DELETE OR UPDATE OF role, is_owner, user_id, project_key ON public.project_members
FOR EACH ROW EXECUTE FUNCTION public.fence_project_member_delivery();
--> statement-breakpoint
CREATE FUNCTION public.update_project_settings(p_project text, p_actor uuid, p_patch jsonb)
RETURNS SETOF public.projects LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.project_members m WHERE m.project_key = p_project AND m.user_id = p_actor AND m.role = 'admin';
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY UPDATE public.projects p SET
    name = CASE WHEN p_patch ? 'name' THEN p_patch->>'name' ELSE p.name END,
    allowed_origins = CASE WHEN p_patch ? 'allowed_origins' THEN ARRAY(SELECT jsonb_array_elements_text(p_patch->'allowed_origins')) ELSE p.allowed_origins END,
    widget_private = CASE WHEN p_patch ? 'widget_private' THEN (p_patch->>'widget_private')::boolean ELSE p.widget_private END,
    feedback_access = CASE WHEN p_patch ? 'feedback_access' THEN p_patch->>'feedback_access' ELSE p.feedback_access END,
    updated_at = now()
    WHERE p.public_key = p_project RETURNING p.*;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.change_project_member_role(text, uuid, uuid, text), public.remove_project_member(text, uuid, uuid),
  public.change_project_member_role_unfenced(text, uuid, uuid, text), public.remove_project_member_unfenced(text, uuid, uuid),
  public.update_project_settings(text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.change_project_member_role(text, uuid, uuid, text), public.remove_project_member(text, uuid, uuid),
  public.change_project_member_role_unfenced(text, uuid, uuid, text), public.remove_project_member_unfenced(text, uuid, uuid),
  public.update_project_settings(text, uuid, jsonb) TO service_role;
`

// Atomic reads close the gap between an API access check and its query.
export const projectPrivacyReadSql = `
CREATE FUNCTION public.read_project_feedback(p_project text, p_actor uuid)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_private boolean; v_access text; v_role text; v_owner boolean;
BEGIN
  SELECT p.widget_private, p.feedback_access INTO v_private, v_access FROM public.projects p WHERE p.public_key=p_project FOR SHARE;
  SELECT m.role, m.is_owner INTO v_role, v_owner FROM public.project_members m WHERE m.project_key=p_project AND m.user_id=p_actor;
  IF v_role IS NULL OR (v_private AND NOT (v_access='team' OR (v_access='admins' AND (v_role='admin' OR v_owner)))) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.project_id=p_project AND (v_role <> 'guest' OR c.visibility='shared');
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.lock_agent_share(p_share uuid, p_token_hash text)
RETURNS public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE; v_project text; v_private boolean;
BEGIN
  SELECT s.project_id INTO v_project FROM public.feedback_shares s WHERE s.id=p_share;
  SELECT p.widget_private INTO v_private FROM public.projects p WHERE p.public_key=v_project FOR SHARE;
  SELECT s.* INTO v_share FROM public.feedback_shares s WHERE s.id=p_share FOR SHARE;
  IF NOT FOUND OR p_token_hash IS NULL OR v_share.access_token_hash IS DISTINCT FROM p_token_hash
    OR v_share.revoked_at IS NOT NULL OR v_share.expires_at <= clock_timestamp()
    OR (v_share.created_by='system' AND v_private) THEN RAISE EXCEPTION 'share_unavailable'; END IF;
  RETURN v_share;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.read_share_feedback(p_share uuid, p_token_hash text DEFAULT NULL)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE;
BEGIN
  v_share := public.lock_agent_share(p_share,p_token_hash);
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.project_id=v_share.project_id AND c.visibility='shared' AND c.status='approved'
    AND (v_share.scope_type='project' OR EXISTS (SELECT 1 FROM public.feedback_share_items i WHERE i.share_id=p_share AND i.comment_id=c.id));
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_project_feedback(text, uuid), public.read_share_feedback(uuid,text), public.lock_agent_share(uuid,text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.read_project_feedback(text, uuid), public.read_share_feedback(uuid,text), public.lock_agent_share(uuid,text) TO service_role;
`

// Operations returning feedback use the same project-first privacy boundary.
export const projectPrivacyOperationsSql = `
ALTER FUNCTION public.apply_agent_feedback_operation(uuid, uuid, text, text, text, text, jsonb, text) RENAME TO apply_agent_feedback_operation_unchecked;
--> statement-breakpoint
CREATE FUNCTION public.apply_agent_feedback_operation(p_share_id uuid, p_comment_id uuid, p_agent_id text, p_idempotency_key text,
  p_operation text, p_event_type text, p_payload jsonb, p_implementation_status text, p_token_hash text DEFAULT NULL)
RETURNS TABLE(outcome text, event_id bigint, comment_row jsonb) LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE; v_project text;
BEGIN
  v_share := public.lock_agent_share(p_share_id,p_token_hash);
  v_project := v_share.project_id;
  PERFORM 1 FROM public.comments c WHERE c.id=p_comment_id AND c.project_id=v_project AND c.visibility='shared' AND c.status='approved'
    AND (v_share.scope_type <> 'page' OR c.url=v_share.scope_page_url) FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_found'::text,NULL::bigint,NULL::jsonb; RETURN; END IF;
  IF v_share.scope_type <> 'project' THEN
    PERFORM 1 FROM public.feedback_share_items i WHERE i.share_id=p_share_id AND i.comment_id=p_comment_id FOR SHARE;
    IF NOT FOUND THEN RETURN QUERY SELECT 'not_found'::text,NULL::bigint,NULL::jsonb; RETURN; END IF;
  END IF;
  RETURN QUERY SELECT * FROM public.apply_agent_feedback_operation_unchecked(p_share_id, p_comment_id, p_agent_id,
    p_idempotency_key, p_operation, p_event_type, p_payload, p_implementation_status);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.apply_agent_feedback_operation(uuid, uuid, text, text, text, text, jsonb, text, text),
 public.apply_agent_feedback_operation_unchecked(uuid, uuid, text, text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.apply_agent_feedback_operation(uuid, uuid, text, text, text, text, jsonb, text, text),
 public.apply_agent_feedback_operation_unchecked(uuid, uuid, text, text, text, text, jsonb, text) TO service_role;
`

// Actor-bound operations and credential issuance share the project privacy fence.
export const projectPrivacyActorSql = `
-- Membership revocations cannot commit while this project lock is held. Plain
-- membership reads avoid the inverse row->project order of direct/cascade writes.
CREATE FUNCTION public.lock_feedback_actor(p_project text, p_actor uuid, p_capability text)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_private boolean; v_access text; v_role text;
BEGIN
  SELECT p.widget_private, p.feedback_access INTO v_private,v_access FROM public.projects p WHERE p.public_key=p_project FOR SHARE;
  SELECT m.role INTO v_role FROM public.project_members m WHERE m.project_key=p_project AND m.user_id=p_actor;
  IF v_role IS NULL OR p_capability IS NULL OR p_capability NOT IN ('feedback:read','feedback:manage','agent:operate','integrations:send')
    OR (p_capability <> 'feedback:read' AND v_role NOT IN ('admin','member'))
    OR (v_private AND NOT (v_access='team' OR (v_access='admins' AND v_role='admin'))) THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN v_role;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.read_actor_comment(p_project text, p_actor uuid, p_comment uuid, p_capability text)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_role text;
BEGIN
  v_role := public.lock_feedback_actor(p_project,p_actor,p_capability);
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project
    AND (v_role <> 'guest' OR c.visibility='shared') FOR SHARE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mutate_actor_feedback(p_project text, p_actor uuid, p_comment uuid, p_patch jsonb)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:manage');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  PERFORM 1 FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_patch ? 'status' THEN
    -- Preserve the existing GitHub creation/uncertainty fence.
    PERFORM * FROM public.update_comment_review_status(p_comment,p_project,p_patch->>'status');
  END IF;
  IF p_patch ? 'visibility' AND p_patch->>'visibility' NOT IN ('shared','internal') THEN RAISE EXCEPTION 'invalid_visibility'; END IF;
  RETURN QUERY UPDATE public.comments c SET
    visibility=CASE WHEN p_patch ? 'visibility' THEN p_patch->>'visibility' ELSE c.visibility END,
    implementation_status=CASE WHEN p_patch ? 'implementation_status' THEN p_patch->>'implementation_status' ELSE c.implementation_status END,
    claimed_by_agent_id=CASE WHEN p_patch ? 'claimed_by_agent_id' THEN p_patch->>'claimed_by_agent_id' ELSE c.claimed_by_agent_id END,
    updated_at=now() WHERE c.id=p_comment AND c.project_id=p_project RETURNING c.*;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.accept_actor_comment_if_open(p_project text,p_actor uuid,p_comment uuid)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'integrations:send');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  RETURN QUERY UPDATE public.comments c SET status='approved',updated_at=now()
    WHERE c.id=p_comment AND c.project_id=p_project AND c.status='pending' RETURNING c.*;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.create_actor_share(p_project text, p_actor uuid, p_share jsonb, p_comments uuid[])
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_share public.feedback_shares%ROWTYPE;
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  IF p_share->>'scope_type' NOT IN ('page','selection') OR (p_share->>'scope_type'='page' AND nullif(p_share->>'scope_page_url','') IS NULL) THEN RAISE EXCEPTION 'invalid_share_scope'; END IF;
  SELECT array_agg(eligible.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c WHERE c.id=ANY(p_comments) AND c.project_id=p_project AND c.visibility='shared' AND c.status='approved'
      AND (p_share->>'scope_type' <> 'page' OR c.url=p_share->>'scope_page_url') ORDER BY c.id FOR SHARE
  ) eligible;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(p_comments) THEN RAISE EXCEPTION 'share_comments_changed'; END IF;
  INSERT INTO public.feedback_shares(project_id,scope_type,scope_page_url,slug,access_token_hash,access_token_ciphertext,created_by,expires_at)
    VALUES(p_project,p_share->>'scope_type',p_share->>'scope_page_url',p_share->>'slug',p_share->>'access_token_hash',p_share->>'access_token_ciphertext','reviewer',(p_share->>'expires_at')::timestamptz)
    RETURNING * INTO v_share;
  INSERT INTO public.feedback_share_items(share_id,comment_id) SELECT v_share.id,unnest(v_ids);
  INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
    VALUES(v_share.id,'reviewer',p_actor::text,'share.created',jsonb_build_object('scopeType',v_share.scope_type,'commentCount',cardinality(v_ids)));
  RETURN NEXT v_share;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.read_actor_share(p_share uuid, p_actor uuid)
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_project text;
BEGIN
  SELECT s.project_id INTO v_project FROM public.feedback_shares s WHERE s.id=p_share;
  PERFORM public.lock_feedback_actor(v_project,p_actor,'agent:operate');
  RETURN QUERY SELECT s.* FROM public.feedback_shares s WHERE s.id=p_share AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() FOR SHARE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.rotate_actor_share(p_share uuid,p_actor uuid,p_expected_hash text,p_expected_cipher text,p_hash text,p_cipher text)
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_project text;
BEGIN
  SELECT s.project_id INTO v_project FROM public.feedback_shares s WHERE s.id=p_share;
  PERFORM public.lock_feedback_actor(v_project,p_actor,'agent:operate');
  RETURN QUERY UPDATE public.feedback_shares s SET access_token_hash=p_hash,access_token_ciphertext=p_cipher
    WHERE s.id=p_share AND s.access_token_hash=p_expected_hash AND s.access_token_ciphertext=p_expected_cipher
      AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() RETURNING s.*;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_feedback_actor(text,uuid,text), public.read_actor_comment(text,uuid,uuid,text),
 public.accept_actor_comment_if_open(text,uuid,uuid), public.mutate_actor_feedback(text,uuid,uuid,jsonb), public.create_actor_share(text,uuid,jsonb,uuid[]), public.read_actor_share(uuid,uuid),
 public.rotate_actor_share(uuid,uuid,text,text,text,text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.lock_feedback_actor(text,uuid,text), public.read_actor_comment(text,uuid,uuid,text),
 public.accept_actor_comment_if_open(text,uuid,uuid), public.mutate_actor_feedback(text,uuid,uuid,jsonb), public.create_actor_share(text,uuid,jsonb,uuid[]), public.read_actor_share(uuid,uuid),
 public.rotate_actor_share(uuid,uuid,text,text,text,text) TO service_role;
`

// Premium widget handoff is owner-only until collaborator seat enforcement is
// deployed. Authorization, billing, selection validation, acceptance, and
// idempotent share creation deliberately live in one database transaction.
export const widgetAgentShareSql = `
CREATE FUNCTION public.create_widget_agent_share(
  p_project text,
  p_actor uuid,
  p_page_url text,
  p_idempotency_key text,
  p_request_hash text,
  p_allowed_prices text[],
  p_share jsonb,
  p_comments uuid[]
)
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_is_owner boolean;
  v_status text;
  v_price text;
  v_requested uuid[];
  v_ids uuid[];
  v_share public.feedback_shares%ROWTYPE;
BEGIN
  IF p_page_url IS NULL OR p_page_url = ''
    OR p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$'
    OR p_request_hash !~ '^[0-9a-f]{64}$'
    OR cardinality(p_comments) IS NULL OR cardinality(p_comments) < 1 OR cardinality(p_comments) > 100
    OR cardinality(p_allowed_prices) IS NULL OR cardinality(p_allowed_prices) < 1 THEN
    RAISE EXCEPTION 'invalid_widget_agent_request';
  END IF;

  SELECT array_agg(DISTINCT requested.id ORDER BY requested.id)
    INTO v_requested FROM unnest(p_comments) requested(id);
  IF cardinality(v_requested) <> cardinality(p_comments) THEN
    RAISE EXCEPTION 'invalid_selection';
  END IF;

  -- Keep the lock order aligned with every membership-sensitive mutation.
  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  SELECT m.is_owner INTO v_is_owner FROM public.project_members m
    WHERE m.project_key=p_project AND m.user_id=p_actor;
  IF v_is_owner IS DISTINCT FROM true THEN RAISE EXCEPTION 'seat_limit_reached'; END IF;

  SELECT b.subscription_status,b.price_id INTO v_status,v_price
    FROM public.billing_accounts b WHERE b.user_id=p_actor FOR SHARE;
  IF v_status IS NULL OR v_status NOT IN ('active','trialing') OR v_price IS NULL OR NOT (v_price=ANY(p_allowed_prices)) THEN
    RAISE EXCEPTION 'upgrade_required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'crrt-widget-agent:' || p_project || ':' || p_actor::text || ':' || p_idempotency_key, 0
  ));
  SELECT s.* INTO v_share FROM public.feedback_shares s
    WHERE s.project_id=p_project AND s.actor_user_id=p_actor AND s.idempotency_key=p_idempotency_key
    FOR UPDATE;
  IF v_share.id IS NOT NULL THEN
    IF v_share.request_hash IS DISTINCT FROM p_request_hash THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    RETURN NEXT v_share;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  SELECT array_agg(eligible.id ORDER BY eligible.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c
      WHERE c.id=ANY(p_comments) AND c.project_id=p_project AND c.url=p_page_url
        AND c.visibility='shared' AND c.status IN ('pending','approved')
        AND coalesce(c.implementation_status,'unassigned') NOT IN ('done','ready_for_testing')
      ORDER BY c.id FOR UPDATE
  ) eligible;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(p_comments) THEN
    RAISE EXCEPTION 'invalid_selection';
  END IF;

  UPDATE public.comments c SET status='approved',updated_at=now()
    WHERE c.id=ANY(v_ids) AND c.project_id=p_project AND c.status='pending';
  INSERT INTO public.feedback_shares(
    project_id,scope_type,scope_page_url,slug,access_token_hash,access_token_ciphertext,
    created_by,actor_user_id,idempotency_key,request_hash,expires_at
  ) VALUES(
    p_project,'selection',p_page_url,p_share->>'slug',p_share->>'access_token_hash',
    p_share->>'access_token_ciphertext','reviewer',p_actor,p_idempotency_key,p_request_hash,
    (p_share->>'expires_at')::timestamptz
  ) RETURNING * INTO v_share;
  INSERT INTO public.feedback_share_items(share_id,comment_id)
    SELECT v_share.id,unnest(v_ids);
  INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
    VALUES(v_share.id,'reviewer',p_actor::text,'share.created',
      jsonb_build_object('scopeType','selection','commentCount',cardinality(v_ids),'source','widget'));
  RETURN NEXT v_share;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.create_widget_agent_share(text,uuid,text,text,text,text[],jsonb,uuid[])
  FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.create_widget_agent_share(text,uuid,text,text,text,text[],jsonb,uuid[])
  TO service_role;
`

// Agent streams and presence use the same current-token boundary as comment ops.
export const projectPrivacyAgentSql = `
CREATE FUNCTION public.read_agent_events(p_share uuid,p_token_hash text,p_after bigint,p_limit integer)
RETURNS SETOF public.feedback_events LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE;
BEGIN
  v_share := public.lock_agent_share(p_share,p_token_hash);
  RETURN QUERY SELECT e.* FROM public.feedback_events e WHERE e.share_id=p_share AND e.id>p_after
    AND ((e.comment_id IS NULL AND e.event_type IN ('presence.updated','share.created')) OR EXISTS(
      SELECT 1 FROM public.comments c WHERE c.id=e.comment_id AND c.project_id=v_share.project_id AND c.visibility='shared' AND c.status='approved'
        AND (v_share.scope_type <> 'page' OR c.url=v_share.scope_page_url)
        AND (v_share.scope_type='project' OR EXISTS(SELECT 1 FROM public.feedback_share_items i WHERE i.share_id=p_share AND i.comment_id=c.id))
    ))
    ORDER BY e.id LIMIT greatest(1,least(100,p_limit));
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.write_agent_presence(p_share uuid,p_token_hash text,p_agent text,p_status text,p_summary text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_previous public.agent_presence%ROWTYPE;
BEGIN
  PERFORM public.lock_agent_share(p_share,p_token_hash);
  -- Serialize first insert as well as updates for this share/agent.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-presence:' || p_share::text || ':' || p_agent,0));
  SELECT a.* INTO v_previous FROM public.agent_presence a WHERE a.share_id=p_share AND a.agent_id=p_agent;
  INSERT INTO public.agent_presence(share_id,agent_id,status,summary,last_seen_at) VALUES(p_share,p_agent,p_status,p_summary,now())
    ON CONFLICT(share_id,agent_id) DO UPDATE SET status=EXCLUDED.status,summary=EXCLUDED.summary,last_seen_at=EXCLUDED.last_seen_at;
  IF v_previous.agent_id IS NULL OR v_previous.status IS DISTINCT FROM p_status OR v_previous.summary IS DISTINCT FROM p_summary THEN
    INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
      VALUES(p_share,'agent',p_agent,'presence.updated',jsonb_build_object('status',p_status,'summary',p_summary));
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_agent_events(uuid,text,bigint,integer), public.write_agent_presence(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.read_agent_events(uuid,text,bigint,integer), public.write_agent_presence(uuid,text,text,text,text) TO service_role;
`

// A durable outbound fence survives timeouts and uncertain provider results.
export const projectPrivacyDispatchSql = `
CREATE FUNCTION public.tracker_dispatch_pending(p_project text)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  SELECT EXISTS(SELECT 1 FROM public.comments c WHERE c.project_id=p_project AND c.github_issue_number IS NULL AND c.github_issue_uncertain_at IS NOT NULL)
    OR EXISTS(SELECT 1 FROM public.comment_external_work w WHERE w.project_id=p_project AND w.state='creating' AND w.uncertain_at IS NOT NULL);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.fence_project_privacy_delivery()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.widget_private AND (NEW.widget_private IS DISTINCT FROM OLD.widget_private OR NEW.feedback_access IS DISTINCT FROM OLD.feedback_access)
    AND public.tracker_dispatch_pending(NEW.public_key) THEN RAISE EXCEPTION 'tracker_dispatch_in_progress'; END IF;
  IF NEW.widget_private AND NEW.feedback_access='admins' AND EXISTS(
    SELECT 1 FROM public.comment_email_batches b JOIN public.comments c ON c.id=b.delivery_id
    WHERE c.project_id=NEW.public_key AND b.status='pending' AND b.lease_token IS NOT NULL
  ) THEN RAISE EXCEPTION 'feedback_delivery_in_progress'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.fence_comment_delivery_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (OLD.github_issue_number IS NULL AND OLD.github_issue_uncertain_at IS NOT NULL)
    OR EXISTS(SELECT 1 FROM public.comment_external_work w WHERE w.comment_id=OLD.id AND w.state='creating' AND w.uncertain_at IS NOT NULL)
    THEN RAISE EXCEPTION 'tracker_dispatch_in_progress'; END IF;
  IF EXISTS(SELECT 1 FROM public.comment_email_batches b WHERE b.delivery_id=OLD.id AND b.status='pending' AND b.lease_token IS NOT NULL)
    THEN RAISE EXCEPTION 'feedback_delivery_in_progress'; END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.begin_actor_tracker_dispatch(p_project text,p_actor uuid,p_comment uuid,p_lease uuid,p_work uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'integrations:send');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  PERFORM 1 FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project AND c.status IN ('pending','approved') FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_work IS NULL THEN
    IF NOT public.mark_comment_github_issue_uncertain(p_comment,p_project,p_lease) THEN RETURN false; END IF;
    UPDATE public.comments SET github_issue_lease_expires_at='infinity'::timestamptz
      WHERE id=p_comment AND project_id=p_project AND github_issue_lease_token=p_lease;
    RETURN true;
  END IF;
  UPDATE public.comment_external_work w SET uncertain_at=now(),lease_expires_at='infinity'::timestamptz,updated_at=now()
    WHERE w.id=p_work AND w.comment_id=p_comment AND w.project_id=p_project AND w.state='creating'
      AND w.lease_token=p_lease AND w.uncertain_at IS NULL AND w.lease_expires_at>clock_timestamp();
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tracker_dispatch_pending(text),public.begin_actor_tracker_dispatch(text,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.tracker_dispatch_pending(text),public.begin_actor_tracker_dispatch(text,uuid,uuid,uuid,uuid) TO service_role;
`

export const projectPrivacyEventSql = `
CREATE FUNCTION public.guard_share_comment_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE; v_project text; v_private boolean;
BEGIN
  IF NEW.comment_id IS NULL THEN RETURN NEW; END IF;
  SELECT s.project_id INTO v_project FROM public.feedback_shares s WHERE s.id=NEW.share_id;
  SELECT p.widget_private INTO v_private FROM public.projects p WHERE p.public_key=v_project FOR SHARE;
  SELECT s.* INTO v_share FROM public.feedback_shares s WHERE s.id=NEW.share_id FOR SHARE;
  IF NOT FOUND OR v_share.revoked_at IS NOT NULL OR v_share.expires_at<=clock_timestamp()
    OR (v_share.created_by='system' AND v_private) THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.comments c WHERE c.id=NEW.comment_id AND c.project_id=v_project AND c.visibility='shared' AND c.status='approved'
    AND (v_share.scope_type <> 'page' OR c.url=v_share.scope_page_url) FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_share.scope_type <> 'project' THEN
    PERFORM 1 FROM public.feedback_share_items i WHERE i.share_id=NEW.share_id AND i.comment_id=NEW.comment_id FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_share_comment_event BEFORE INSERT ON public.feedback_events FOR EACH ROW EXECUTE FUNCTION public.guard_share_comment_event();
--> statement-breakpoint
CREATE FUNCTION public.read_agent_operation_key(p_share uuid,p_token_hash text,p_agent text,p_key text)
RETURNS SETOF public.feedback_operation_keys LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_agent_share(p_share,p_token_hash);
  RETURN QUERY SELECT k.* FROM public.feedback_operation_keys k WHERE k.share_id=p_share AND k.agent_id=p_agent AND k.idempotency_key=p_key;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_share_comment_event(),public.read_agent_operation_key(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.read_agent_operation_key(uuid,text,text,text) TO service_role;
`

// Expand/contract: preserve legacy RPCs; only the new app calls the v2 contract.
// Infinite active leases fence legacy claimers too, until exact-sender completion.
export const projectPrivacyRecoverySql = `
CREATE FUNCTION public.claim_comment_github_issue_v2(
	p_comment_id uuid,
	p_project_key text,
	p_lease_token uuid,
	p_lease_seconds integer,
	p_recovery boolean DEFAULT false
)
RETURNS SETOF public.comments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project_key, 0));

	RETURN QUERY
	UPDATE public.comments AS comment
	SET
		github_issue_lease_token = p_lease_token,
		github_issue_lease_expires_at = CASE WHEN p_recovery THEN 'infinity'::timestamptz ELSE now() + make_interval(
			secs => least(greatest(p_lease_seconds, 30), 900)
		) END
	WHERE comment.id = p_comment_id
		AND comment.project_id = p_project_key
		AND comment.status IN ('pending', 'approved')
		AND comment.github_issue_number IS NULL
		AND (
			(p_recovery AND comment.github_issue_uncertain_at IS NOT NULL AND (comment.github_issue_lease_token IS NULL OR comment.github_issue_lease_expires_at = '-infinity'::timestamptz))
			OR
			(NOT p_recovery AND comment.github_issue_uncertain_at IS NULL)
		)
		AND (
			comment.github_issue_lease_token IS NULL
			OR comment.github_issue_lease_expires_at <= now()
		)
	RETURNING comment.*;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.release_comment_github_issue_v2(
	p_comment_id uuid,
	p_project_key text,
	p_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_updated integer;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project_key, 0));

	UPDATE public.comments AS comment
	SET
		github_issue_lease_token = NULL,
		github_issue_lease_expires_at = NULL
	WHERE comment.id = p_comment_id
		AND comment.project_id = p_project_key
		AND comment.github_issue_lease_token = p_lease_token
		AND comment.github_issue_number IS NULL AND comment.github_issue_uncertain_at IS NULL;

	GET DIAGNOSTICS v_updated = ROW_COUNT;
	RETURN v_updated = 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.claim_comment_github_issue_v2(uuid,text,uuid,integer,boolean),public.release_comment_github_issue_v2(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.claim_comment_github_issue_v2(uuid,text,uuid,integer,boolean),public.release_comment_github_issue_v2(uuid,text,uuid) TO service_role;
--> statement-breakpoint
-- Negative infinity is a durable acknowledgment that this exact sender callback settled.
-- Expired leases and absent coordination sessions are deliberately not acknowledgments.
CREATE FUNCTION public.acknowledge_tracker_dispatch_stopped(p_project text,p_comment uuid,p_lease uuid,p_work uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.projects WHERE public_key=p_project FOR SHARE;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  PERFORM 1 FROM public.comments WHERE id=p_comment AND project_id=p_project FOR UPDATE;
  IF p_work IS NULL THEN
    UPDATE public.comments SET github_issue_lease_expires_at='-infinity'::timestamptz
      WHERE id=p_comment AND project_id=p_project AND github_issue_lease_token=p_lease
        AND github_issue_number IS NULL AND github_issue_uncertain_at IS NOT NULL;
  ELSE
    UPDATE public.comment_external_work SET lease_expires_at='-infinity'::timestamptz,updated_at=now()
      WHERE id=p_work AND project_id=p_project AND comment_id=p_comment AND lease_token=p_lease
        AND state='creating' AND uncertain_at IS NOT NULL;
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.acknowledge_tracker_dispatch_stopped(text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.acknowledge_tracker_dispatch_stopped(text,uuid,uuid,uuid) TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.resolve_actor_tracker_dispatch(p_project text,p_actor uuid,p_comment uuid,p_provider text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('crrt-tracker-dispatch:' || p_project,0)) THEN RAISE EXCEPTION 'tracker_dispatch_active'; END IF;
  IF public.lock_feedback_actor(p_project,p_actor,'integrations:send') <> 'admin' THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  PERFORM 1 FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_provider='github' THEN
    IF EXISTS(SELECT 1 FROM public.comments WHERE id=p_comment AND project_id=p_project AND github_issue_uncertain_at IS NOT NULL AND github_issue_lease_token IS NOT NULL AND github_issue_lease_expires_at IS DISTINCT FROM '-infinity'::timestamptz) THEN RAISE EXCEPTION 'tracker_dispatch_unconfirmed'; END IF;
    UPDATE public.comments c SET github_issue_uncertain_at=NULL,github_issue_lease_token=NULL,github_issue_lease_expires_at=NULL
      WHERE c.id=p_comment AND c.project_id=p_project AND c.github_issue_number IS NULL AND c.github_issue_uncertain_at IS NOT NULL;
    RETURN FOUND;
  END IF;
  IF p_provider NOT IN ('linear','jira') THEN RAISE EXCEPTION 'invalid_provider'; END IF;
  IF EXISTS(SELECT 1 FROM public.comment_external_work WHERE project_id=p_project AND comment_id=p_comment AND provider=p_provider AND state='creating' AND uncertain_at IS NOT NULL AND lease_expires_at IS DISTINCT FROM '-infinity'::timestamptz) THEN RAISE EXCEPTION 'tracker_dispatch_unconfirmed'; END IF;
  DELETE FROM public.comment_external_work w WHERE w.project_id=p_project AND w.comment_id=p_comment AND w.provider=p_provider
    AND w.state='creating' AND w.uncertain_at IS NOT NULL;
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.resolve_actor_tracker_dispatch(text,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.resolve_actor_tracker_dispatch(text,uuid,uuid,text) TO service_role;
`

// Restore the pre-0032 service RPC contract for already-migrated environments.
export const projectPrivacyLegacyRecoverySql = `
CREATE OR REPLACE FUNCTION public.claim_comment_github_issue(
	p_comment_id uuid,
	p_project_key text,
	p_lease_token uuid,
	p_lease_seconds integer,
	p_recovery boolean DEFAULT false
)
RETURNS SETOF public.comments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project_key, 0));

	RETURN QUERY
	UPDATE public.comments AS comment
	SET
		github_issue_lease_token = p_lease_token,
		github_issue_lease_expires_at = now() + make_interval(
			secs => least(greatest(p_lease_seconds, 30), 900)
		)
	WHERE comment.id = p_comment_id
		AND comment.project_id = p_project_key
		AND comment.status IN ('pending', 'approved')
		AND comment.github_issue_number IS NULL
		AND (
			(p_recovery AND comment.github_issue_uncertain_at IS NOT NULL)
			OR
			(NOT p_recovery AND comment.github_issue_uncertain_at IS NULL)
		)
		AND (
			comment.github_issue_lease_token IS NULL
			OR comment.github_issue_lease_expires_at <= now()
		)
	RETURNING comment.*;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.release_comment_github_issue(
	p_comment_id uuid,
	p_project_key text,
	p_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_updated integer;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project_key, 0));

	UPDATE public.comments AS comment
	SET
		github_issue_lease_token = NULL,
		github_issue_lease_expires_at = NULL
	WHERE comment.id = p_comment_id
		AND comment.project_id = p_project_key
		AND comment.github_issue_lease_token = p_lease_token
		AND comment.github_issue_number IS NULL;

	GET DIAGNOSTICS v_updated = ROW_COUNT;
	RETURN v_updated = 1;
END;
$$;
`

// Owner-sponsored Agent seats are counted across all projects belonging to an
// owner. Database triggers serialize every seat-affecting write, while Agent
// session creation rechecks both billing and capacity in the same transaction.
export const agentCollaboratorSeatsSql = `
CREATE FUNCTION public.agent_collaborator_identity_key(p_user uuid, p_email text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_user IS NOT NULL THEN 'u:' || p_user::text
    WHEN resolved.id IS NOT NULL THEN 'u:' || resolved.id::text
    WHEN nullif(lower(trim(p_email)), '') IS NOT NULL THEN 'e:' || lower(trim(p_email))
  END
  FROM (SELECT 1) seed
  LEFT JOIN LATERAL (
    SELECT u.id FROM auth.users u
    WHERE p_user IS NULL AND lower(u.email) = lower(trim(p_email))
    ORDER BY u.id LIMIT 1
  ) resolved ON true;
$$;
--> statement-breakpoint
CREATE FUNCTION public.agent_collaborator_usage(p_owner uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH owned_projects AS (
    SELECT m.project_key FROM public.project_members m
    WHERE m.user_id = p_owner AND m.is_owner
  ), identities AS (
    SELECT public.agent_collaborator_identity_key(m.user_id, null) AS identity_key
    FROM owned_projects p JOIN public.project_members m ON m.project_key = p.project_key
    WHERE NOT m.is_owner AND m.role IN ('admin', 'member')
    UNION
    SELECT public.agent_collaborator_identity_key(null, i.email)
    FROM owned_projects p JOIN public.project_invites i ON i.project_key = p.project_key
    WHERE i.role IN ('admin', 'member')
  )
  SELECT count(*)::integer FROM identities WHERE identity_key IS NOT NULL
    AND identity_key <> 'u:' || p_owner::text;
$$;
--> statement-breakpoint
CREATE FUNCTION public.agent_collaborator_identity_counted(p_owner uuid, p_user uuid, p_email text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH wanted AS (
    SELECT public.agent_collaborator_identity_key(p_user, p_email) AS identity_key
  ), owned_projects AS (
    SELECT m.project_key FROM public.project_members m
    WHERE m.user_id = p_owner AND m.is_owner
  ), identities AS (
    SELECT public.agent_collaborator_identity_key(m.user_id, null) AS identity_key
    FROM owned_projects p JOIN public.project_members m ON m.project_key = p.project_key
    WHERE NOT m.is_owner AND m.role IN ('admin', 'member')
    UNION
    SELECT public.agent_collaborator_identity_key(null, i.email)
    FROM owned_projects p JOIN public.project_invites i ON i.project_key = p.project_key
    WHERE i.role IN ('admin', 'member')
  )
  SELECT EXISTS (
    SELECT 1 FROM wanted w JOIN identities i ON i.identity_key = w.identity_key
    WHERE w.identity_key IS NOT NULL AND w.identity_key <> 'u:' || p_owner::text
  );
$$;
--> statement-breakpoint
CREATE FUNCTION public.agent_collaborator_has_seat(p_owner uuid, p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_actor = p_owner OR (
    public.agent_collaborator_usage(p_owner) <= 5
    AND EXISTS (
      SELECT 1 FROM public.project_members owned
      JOIN public.project_members actor ON actor.project_key = owned.project_key
      WHERE owned.user_id = p_owner AND owned.is_owner
        AND actor.user_id = p_actor AND NOT actor.is_owner
        AND actor.role IN ('admin', 'member')
    )
  );
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_agent_invite_seat()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner uuid;
  v_user uuid;
BEGIN
  SELECT m.user_id INTO v_owner FROM public.project_members m
    WHERE m.project_key = NEW.project_key AND m.is_owner;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'project_owner_missing'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_owner::text, 0));
  IF NEW.role = 'guest' THEN RETURN NEW; END IF;
  SELECT u.id INTO v_user FROM auth.users u WHERE lower(u.email) = lower(NEW.email) ORDER BY u.id LIMIT 1;
  IF v_user = v_owner OR public.agent_collaborator_identity_counted(v_owner, v_user, NEW.email) THEN RETURN NEW; END IF;
  IF public.agent_collaborator_usage(v_owner) >= 5 THEN RAISE EXCEPTION 'agent_seat_limit_reached'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER zz_enforce_agent_invite_seat
BEFORE INSERT OR UPDATE OF project_key, email, role ON public.project_invites
FOR EACH ROW EXECUTE FUNCTION public.enforce_agent_invite_seat();
--> statement-breakpoint
CREATE FUNCTION public.enforce_agent_member_seat()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT m.user_id INTO v_owner FROM public.project_members m
      WHERE m.project_key = OLD.project_key AND m.is_owner;
  ELSE
    SELECT m.user_id INTO v_owner FROM public.project_members m
      WHERE m.project_key = NEW.project_key AND m.is_owner;
  END IF;
  IF v_owner IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF TG_OP = 'INSERT' AND NEW.is_owner THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'project_owner_missing';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_owner::text, 0));
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.is_owner OR NEW.role = 'guest' OR NEW.user_id = v_owner THEN RETURN NEW; END IF;
  IF public.agent_collaborator_identity_counted(v_owner, NEW.user_id, null) THEN RETURN NEW; END IF;
  IF public.agent_collaborator_usage(v_owner) >= 5 THEN RAISE EXCEPTION 'agent_seat_limit_reached'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER zz_enforce_agent_member_seat
BEFORE INSERT OR DELETE OR UPDATE OF role ON public.project_members
FOR EACH ROW EXECUTE FUNCTION public.enforce_agent_member_seat();
--> statement-breakpoint
CREATE FUNCTION public.accept_project_invite_with_seat(p_user uuid, p_email text, p_project text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_invite public.project_invites%ROWTYPE;
BEGIN
  SELECT i.* INTO v_invite FROM public.project_invites i
    WHERE i.project_key = p_project AND i.email = lower(trim(p_email)) FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key = p_project AND m.user_id = p_user) THEN
      RETURN null;
    END IF;
    RAISE EXCEPTION 'not_found';
  END IF;
  DELETE FROM public.project_invites i WHERE i.project_key = v_invite.project_key AND i.email = v_invite.email;
  INSERT INTO public.project_members(project_key, user_id, role)
    VALUES(v_invite.project_key, p_user, v_invite.role) ON CONFLICT DO NOTHING;
  RETURN v_invite.invited_by;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.create_widget_agent_share(
  p_project text,
  p_actor uuid,
  p_page_url text,
  p_idempotency_key text,
  p_request_hash text,
  p_allowed_prices text[],
  p_share jsonb,
  p_comments uuid[]
)
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_owner uuid;
  v_is_owner boolean;
  v_status text;
  v_price text;
  v_requested uuid[];
  v_ids uuid[];
  v_share public.feedback_shares%ROWTYPE;
BEGIN
  IF p_page_url IS NULL OR p_page_url = ''
    OR p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$'
    OR p_request_hash !~ '^[0-9a-f]{64}$'
    OR cardinality(p_comments) IS NULL OR cardinality(p_comments) < 1 OR cardinality(p_comments) > 100
    OR cardinality(p_allowed_prices) IS NULL OR cardinality(p_allowed_prices) < 1 THEN
    RAISE EXCEPTION 'invalid_widget_agent_request';
  END IF;

  SELECT array_agg(DISTINCT requested.id ORDER BY requested.id)
    INTO v_requested FROM unnest(p_comments) requested(id);
  IF cardinality(v_requested) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  SELECT owner.user_id, actor.is_owner INTO v_owner, v_is_owner
    FROM public.project_members owner JOIN public.project_members actor ON actor.project_key = owner.project_key
    WHERE owner.project_key = p_project AND owner.is_owner AND actor.user_id = p_actor;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'project_access_denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_owner::text, 0));
  IF NOT v_is_owner AND NOT public.agent_collaborator_has_seat(v_owner, p_actor) THEN
    RAISE EXCEPTION 'seat_limit_reached';
  END IF;

  SELECT b.subscription_status,b.price_id INTO v_status,v_price
    FROM public.billing_accounts b WHERE b.user_id=v_owner FOR SHARE;
  IF v_status IS NULL OR v_status NOT IN ('active','trialing') OR v_price IS NULL OR NOT (v_price=ANY(p_allowed_prices)) THEN
    IF v_is_owner THEN RAISE EXCEPTION 'upgrade_required'; END IF;
    RAISE EXCEPTION 'owner_upgrade_required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'crrt-widget-agent:' || p_project || ':' || p_actor::text || ':' || p_idempotency_key, 0
  ));
  SELECT s.* INTO v_share FROM public.feedback_shares s
    WHERE s.project_id=p_project AND s.actor_user_id=p_actor AND s.idempotency_key=p_idempotency_key FOR UPDATE;
  IF v_share.id IS NOT NULL THEN
    IF v_share.request_hash IS DISTINCT FROM p_request_hash THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    RETURN NEXT v_share;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  SELECT array_agg(eligible.id ORDER BY eligible.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c
      WHERE c.id=ANY(p_comments) AND c.project_id=p_project AND c.url=p_page_url
        AND c.visibility='shared' AND c.status IN ('pending','approved')
        AND coalesce(c.implementation_status,'unassigned') NOT IN ('done','ready_for_testing')
      ORDER BY c.id FOR UPDATE
  ) eligible;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  UPDATE public.comments c SET status='approved',updated_at=now()
    WHERE c.id=ANY(v_ids) AND c.project_id=p_project AND c.status='pending';
  INSERT INTO public.feedback_shares(
    project_id,scope_type,scope_page_url,slug,access_token_hash,access_token_ciphertext,
    created_by,actor_user_id,idempotency_key,request_hash,expires_at
  ) VALUES(
    p_project,'selection',p_page_url,p_share->>'slug',p_share->>'access_token_hash',
    p_share->>'access_token_ciphertext','reviewer',p_actor,p_idempotency_key,p_request_hash,
    (p_share->>'expires_at')::timestamptz
  ) RETURNING * INTO v_share;
  INSERT INTO public.feedback_share_items(share_id,comment_id) SELECT v_share.id,unnest(v_ids);
  INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
    VALUES(v_share.id,'reviewer',p_actor::text,'share.created',
      jsonb_build_object('scopeType','selection','commentCount',cardinality(v_ids),'source','widget'));
  RETURN NEXT v_share;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.agent_collaborator_identity_key(uuid,text), public.agent_collaborator_usage(uuid),
  public.agent_collaborator_identity_counted(uuid,uuid,text), public.agent_collaborator_has_seat(uuid,uuid),
  public.accept_project_invite_with_seat(uuid,text,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.agent_collaborator_has_seat(uuid,uuid),
  public.accept_project_invite_with_seat(uuid,text,text) TO service_role;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enforce_agent_invite_seat(), public.enforce_agent_member_seat() FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// The premium widget reads and mutates feedback through actor-bound database
// functions. Both operations hold the project authorization fence and validate
// the exact current-page selection before returning any rows.
export const widgetAgentWorkflowSql = `
CREATE FUNCTION public.read_widget_agent_feedback(p_project text,p_actor uuid,p_page_url text)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  RETURN QUERY SELECT c.* FROM public.comments c
    WHERE c.project_id=p_project AND c.url=p_page_url AND c.visibility='shared'
      AND c.status IN ('pending','approved')
      AND coalesce(c.implementation_status,'unassigned') <> 'done'
    ORDER BY c.created_at DESC FOR SHARE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mutate_widget_feedback_batch(
  p_project text,
  p_actor uuid,
  p_page_url text,
  p_comments uuid[],
  p_action text
)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_requested uuid[];
  v_ids uuid[];
  v_id uuid;
BEGIN
  IF p_page_url IS NULL OR p_page_url = '' OR p_action NOT IN ('accept','reject','resolve')
    OR cardinality(p_comments) IS NULL OR cardinality(p_comments) < 1 OR cardinality(p_comments) > 100 THEN
    RAISE EXCEPTION 'invalid_widget_feedback_request';
  END IF;
  SELECT array_agg(DISTINCT requested.id ORDER BY requested.id)
    INTO v_requested FROM unnest(p_comments) requested(id);
  IF cardinality(v_requested) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:manage');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  SELECT array_agg(selected.id ORDER BY selected.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c
      WHERE c.id=ANY(v_requested) AND c.project_id=p_project AND c.url=p_page_url
        AND c.visibility='shared'
        AND CASE WHEN p_action='resolve'
          THEN c.status='approved' AND coalesce(c.implementation_status,'unassigned') <> 'done'
          ELSE c.status IN ('pending','approved','rejected') END
      ORDER BY c.id FOR UPDATE
  ) selected;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(v_requested) THEN
    RAISE EXCEPTION 'invalid_selection';
  END IF;

  IF p_action IN ('accept','reject') THEN
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM * FROM public.update_comment_review_status(
        v_id,p_project,CASE WHEN p_action='accept' THEN 'approved' ELSE 'rejected' END
      );
    END LOOP;
  ELSE
    UPDATE public.comments c SET implementation_status='done',claimed_by_agent_id=null,updated_at=now()
      WHERE c.id=ANY(v_ids) AND c.project_id=p_project;
  END IF;
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.id=ANY(v_ids) AND c.project_id=p_project
    ORDER BY c.created_at DESC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_widget_agent_feedback(text,uuid,text),
  public.mutate_widget_feedback_batch(text,uuid,text,uuid[],text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.read_widget_agent_feedback(text,uuid,text),
  public.mutate_widget_feedback_batch(text,uuid,text,uuid[],text) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// Forward replacement: preserve the reviewed seat migration and repair owner promotions.
export const agentMemberSeatSql = `
CREATE OR REPLACE FUNCTION public.enforce_agent_member_seat()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT m.user_id INTO v_owner FROM public.project_members m
      WHERE m.project_key = OLD.project_key AND m.is_owner;
  ELSE
    SELECT m.user_id INTO v_owner FROM public.project_members m
      WHERE m.project_key = NEW.project_key AND m.is_owner;
  END IF;
  IF v_owner IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF TG_OP = 'INSERT' AND NEW.is_owner THEN RETURN NEW; END IF;
    -- The ownership RPC clears the previous owner before promoting the target.
    IF TG_OP = 'UPDATE' AND NEW.is_owner AND NOT OLD.is_owner
      AND NEW.role = 'admin' AND NEW.user_id = OLD.user_id
      AND NEW.project_key = OLD.project_key THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'project_owner_missing';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_owner::text, 0));
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.is_owner OR NEW.role = 'guest' OR NEW.user_id = v_owner THEN RETURN NEW; END IF;
  IF public.agent_collaborator_identity_counted(v_owner, NEW.user_id, null) THEN RETURN NEW; END IF;
  IF public.agent_collaborator_usage(v_owner) >= 5 THEN RAISE EXCEPTION 'agent_seat_limit_reached'; END IF;
  RETURN NEW;
END;
$$;
`

// Publish acceptance to existing Agent streams in the handoff transaction.
// Inserting the selection items happens only for a new idempotency key.
export const widgetShareReviewEventsSql = `
CREATE FUNCTION public.publish_widget_share_acceptance()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE;
BEGIN
  SELECT s.* INTO v_share FROM public.feedback_shares s WHERE s.id=NEW.share_id;
  IF v_share.actor_user_id IS NULL OR v_share.created_by <> 'reviewer'
    OR v_share.scope_type <> 'selection' THEN RETURN NEW; END IF;
  INSERT INTO public.feedback_events(share_id,comment_id,actor_type,actor_id,event_type,payload)
    SELECT s.id,NEW.comment_id,'reviewer',v_share.actor_user_id::text,'comment.reviewed',
      jsonb_build_object('reviewStatus','accepted')
    FROM public.feedback_shares s
    WHERE s.project_id=v_share.project_id AND s.id<>NEW.share_id
      AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND (s.scope_type='project' OR EXISTS (
        SELECT 1 FROM public.feedback_share_items i WHERE i.share_id=s.id AND i.comment_id=NEW.comment_id
      ));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER publish_widget_share_acceptance AFTER INSERT ON public.feedback_share_items
  FOR EACH ROW EXECUTE FUNCTION public.publish_widget_share_acceptance();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.publish_widget_share_acceptance() FROM PUBLIC,anon,authenticated;
`

// Ownership changes move an entire project between sponsors. Serialize both
// allowances before the existing authorized transfer and reject excess capacity
// afterwards so PostgreSQL rolls the ownership changes back atomically.
export const agentSeatOwnershipCapacitySql = `
CREATE OR REPLACE FUNCTION public.change_project_member_role(
  p_project_key text, p_actor_user_id uuid, p_target_user_id uuid, p_role text
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_owner uuid;
  v_sponsor uuid;
  v_result jsonb;
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project_key FOR UPDATE;
  IF p_role = 'owner' THEN
    SELECT m.user_id INTO v_owner FROM public.project_members m
      WHERE m.project_key = p_project_key AND m.is_owner;
    FOR v_sponsor IN
      SELECT DISTINCT sponsor FROM unnest(ARRAY[v_owner, p_target_user_id]) sponsors(sponsor)
      WHERE sponsor IS NOT NULL ORDER BY sponsor
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_sponsor::text, 0));
    END LOOP;
  END IF;
  v_result := public.change_project_member_role_unfenced(p_project_key, p_actor_user_id, p_target_user_id, p_role);
  IF p_role = 'owner' AND v_result->>'status' = 'updated'
    AND public.agent_collaborator_usage(p_target_user_id) > 5 THEN
    RAISE EXCEPTION 'agent_seat_limit_reached';
  END IF;
  RETURN v_result;
END;
$$;
`

// Fence the owner lookup before waiting on the sponsor allowance. Ownership
// transfers acquire the same project row exclusively before either sponsor lock.
// Role updates/deletes already take the delivery fence with NOWAIT before this
// trigger; inserts can safely wait for the shared project fence.
export const agentSeatOwnerFenceSql = agentCollaboratorSeatsSql
  .slice(agentCollaboratorSeatsSql.indexOf('CREATE FUNCTION public.enforce_agent_invite_seat()'), agentCollaboratorSeatsSql.indexOf('CREATE TRIGGER zz_enforce_agent_invite_seat'))
  .replace('CREATE FUNCTION public.', 'CREATE OR REPLACE FUNCTION public.')
  .replace('BEGIN\n  SELECT m.user_id INTO v_owner', 'BEGIN\n  PERFORM 1 FROM public.projects p WHERE p.public_key = NEW.project_key FOR SHARE;\n  SELECT m.user_id INTO v_owner')
  + agentMemberSeatSql.replace('BEGIN\n  IF TG_OP', "BEGIN\n  IF TG_OP = 'INSERT' THEN\n    PERFORM 1 FROM public.projects p WHERE p.public_key = NEW.project_key FOR SHARE;\n  END IF;\n  IF TG_OP")

export const widgetAgentWorkflowUpgradeSql = widgetAgentWorkflowSql.replaceAll(
  'CREATE FUNCTION public.', 'CREATE OR REPLACE FUNCTION public.',
)

// One forward repair also installs the original seat functions when an earlier
// stack layer has advanced Drizzle's timestamp past the published seat migration.
// Keep published SQL immutable and install only the final trigger definitions.
export const agentCollaboratorSeatsUpgradeSql = agentCollaboratorSeatsSql
  .replaceAll('CREATE FUNCTION public.', 'CREATE OR REPLACE FUNCTION public.')
  .replace(
    /CREATE OR REPLACE FUNCTION public\.enforce_agent_invite_seat\(\)[\s\S]*?(?=CREATE TRIGGER zz_enforce_agent_invite_seat)/,
    () => agentSeatOwnerFenceSql.slice(0, agentSeatOwnerFenceSql.indexOf('CREATE OR REPLACE FUNCTION public.enforce_agent_member_seat()')),
  )
  .replace(
    /CREATE OR REPLACE FUNCTION public\.enforce_agent_member_seat\(\)[\s\S]*?(?=CREATE TRIGGER zz_enforce_agent_member_seat)/,
    () => agentSeatOwnerFenceSql.slice(agentSeatOwnerFenceSql.indexOf('CREATE OR REPLACE FUNCTION public.enforce_agent_member_seat()')) + '\n--> statement-breakpoint\n',
  )
  .replace('CREATE TRIGGER zz_enforce_agent_invite_seat', 'DROP TRIGGER IF EXISTS zz_enforce_agent_invite_seat ON public.project_invites;\n--> statement-breakpoint\nCREATE TRIGGER zz_enforce_agent_invite_seat')
  .replace('CREATE TRIGGER zz_enforce_agent_member_seat', 'DROP TRIGGER IF EXISTS zz_enforce_agent_member_seat ON public.project_members;\n--> statement-breakpoint\nCREATE TRIGGER zz_enforce_agent_member_seat')
  + '\n--> statement-breakpoint\n' + agentSeatOwnershipCapacitySql

// Deployment-owned switch: migration is inert until the Cloud deployment enables it.
// Never expose configuration or usage writes to a publishable key.
export const cloudPlanSettings = pgTable('cloud_plan_settings', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
}, (t) => ({ singleton: check('cloud_plan_settings_singleton', sql`${t.id} = 1`) })).enableRLS()

// No resource FK: deleting feedback must never refund monthly usage.
export const cloudUsage = pgTable('cloud_usage', {
  resourceId: uuid('resource_id').notNull(),
  resource: text('resource').notNull(),
  ownerId: uuid('owner_id').notNull().references(() => authUsers.id, { onDelete: 'restrict' }),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  windowEnd: timestamp('window_end', { withTimezone: true }).notNull(),
  released: boolean('released').notNull().default(false),
}, (t) => ({
  pk: primaryKey({ columns: [t.resource, t.resourceId] }),
  ownerWindow: index('cloud_usage_owner_window_idx').on(t.ownerId, t.windowStart, t.resource),
  resourceCheck: check('cloud_usage_resource_check', sql`${t.resource} in ('comments', 'product_audits')`),
  windowCheck: check('cloud_usage_window_check', sql`${t.windowEnd} > ${t.windowStart}`),
})).enableRLS()

// Complete Cloud guard source. The first stack layer installs every function/trigger.
export const cloudPlansSql = `
INSERT INTO public.cloud_plan_settings(id, enabled) VALUES (1, false);
--> statement-breakpoint
CREATE FUNCTION public.cloud_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT enabled FROM public.cloud_plan_settings WHERE id=1), false);
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_owner(p_project text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner uuid;
BEGIN
  PERFORM 1 FROM public.projects WHERE public_key=p_project FOR SHARE;
  SELECT user_id INTO v_owner FROM public.project_members WHERE project_key=p_project AND is_owner;
  RETURN v_owner;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_limit(p_owner uuid, p_resource text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_resource
    WHEN 'projects' THEN CASE WHEN plan='studio' THEN 50 ELSE 10 END
    WHEN 'internal_users' THEN CASE WHEN plan='studio' THEN 25 ELSE 10 END
    WHEN 'comments' THEN CASE WHEN plan='studio' THEN 10000 ELSE 2000 END
    WHEN 'product_audits' THEN CASE WHEN plan='studio' THEN 30 ELSE 5 END
  END FROM public.billing_accounts WHERE user_id=p_owner;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_usage_count(p_owner uuid, p_resource text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::integer FROM public.cloud_usage u JOIN public.billing_accounts b ON b.user_id=u.owner_id
    WHERE u.owner_id=p_owner AND u.resource=p_resource AND NOT u.released AND u.window_start=b.period_start;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_internal_identities(p_owner uuid) RETURNS TABLE(identity_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'u:' || p_owner::text
  UNION
  SELECT public.agent_collaborator_identity_key(m.user_id,null)
    FROM public.project_members m JOIN public.project_members o ON o.project_key=m.project_key AND o.is_owner
    WHERE o.user_id=p_owner AND m.role IN ('admin','member')
  UNION
  SELECT public.agent_collaborator_identity_key(null,i.email)
    FROM public.project_invites i JOIN public.project_members o ON o.project_key=i.project_key AND o.is_owner
    WHERE o.user_id=p_owner AND i.role IN ('admin','member') AND i.expires_at>now();
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_fail(p_owner uuid, p_resource text, p_used integer DEFAULT 0) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_detail text;
BEGIN
  v_detail:=jsonb_build_object(
    'code','plan_limit','resource',p_resource,'usage',p_used,'limit',public.cloud_limit(p_owner,p_resource),
    'resetAt',CASE WHEN p_resource IN ('comments','product_audits') THEN
      (SELECT period_end FROM public.billing_accounts WHERE user_id=p_owner) END,
    'action',CASE WHEN p_resource='subscription' THEN 'manage_billing' ELSE 'upgrade_or_wait' END)::text;
  RAISE EXCEPTION USING MESSAGE='cloud_plan_limit:' || v_detail, DETAIL=v_detail;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_validate_write(p_owner uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.billing_accounts%ROWTYPE;
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN; END IF;
  IF p_owner IS NULL THEN PERFORM public.cloud_fail(p_owner,'subscription'); END IF;
  SELECT * INTO b FROM public.billing_accounts WHERE user_id=p_owner FOR SHARE;
  IF b.plan IS NULL OR b.plan NOT IN ('pro','studio') OR b.period_start IS NULL OR b.period_start>now()
    OR b.period_end IS NULL OR b.period_end<=now()
    OR NOT coalesce((b.subscription_status IN ('active','trialing')
      OR (b.subscription_status='past_due' AND b.grace_until>now())),false) THEN
    PERFORM public.cloud_fail(p_owner,'subscription');
  END IF;
END;
$$;
--> statement-breakpoint
-- Quota admission alone needs owner-wide serialization. Non-consuming writes
-- validate the billing row without reversing existing workflow/comment locks.
CREATE FUNCTION public.cloud_require_write(p_owner uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-cloud:' || p_owner::text,0));
  PERFORM public.cloud_validate_write(p_owner);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_check_capacity(p_owner uuid, p_resource text, p_increment integer DEFAULT 0) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_used integer;
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN; END IF;
  PERFORM public.cloud_require_write(p_owner);
  IF p_resource='projects' THEN
    SELECT count(*) INTO v_used FROM public.project_members WHERE user_id=p_owner AND is_owner;
  ELSIF p_resource='internal_users' THEN
    SELECT count(*) INTO v_used FROM public.cloud_internal_identities(p_owner);
  ELSE
    v_used:=public.cloud_usage_count(p_owner,p_resource);
  END IF;
  IF v_used+p_increment>public.cloud_limit(p_owner,p_resource) THEN
    PERFORM public.cloud_fail(p_owner,p_resource,v_used);
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_charge(p_owner uuid,p_resource text,p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN; END IF;
  PERFORM public.cloud_require_write(p_owner);
  IF EXISTS(SELECT 1 FROM public.cloud_usage WHERE resource=p_resource AND resource_id=p_id) THEN RETURN; END IF;
  PERFORM public.cloud_check_capacity(p_owner,p_resource,1);
  INSERT INTO public.cloud_usage(resource_id,resource,owner_id,window_start,window_end)
    SELECT p_id,p_resource,user_id,period_start,period_end FROM public.billing_accounts WHERE user_id=p_owner;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_comment_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner uuid;
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  v_owner:=public.cloud_owner(NEW.project_id);
  IF TG_OP='INSERT' THEN
    PERFORM public.cloud_charge(v_owner,'comments',NEW.id);
  ELSIF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    -- Personal feedback imported into Cloud counts once; transferring charged feedback does not recount it.
    PERFORM public.cloud_charge(v_owner,'comments',NEW.id);
  ELSE
    PERFORM public.cloud_validate_write(v_owner);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cloud_comment_guard BEFORE INSERT OR UPDATE ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.cloud_comment_guard();
--> statement-breakpoint
CREATE FUNCTION public.cloud_project_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner uuid;
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  v_owner:=public.cloud_owner(NEW.public_key);
  PERFORM public.cloud_check_capacity(v_owner,'projects');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Deferred so claim_project can atomically insert a project and its owner.
CREATE CONSTRAINT TRIGGER cloud_project_created AFTER INSERT ON public.projects
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cloud_project_guard();
--> statement-breakpoint
CREATE FUNCTION public.cloud_project_update_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.cloud_enabled() THEN
    -- Claim RPC marks an unowned project before inserting its first owner.
    IF public.cloud_owner(NEW.public_key) IS NOT NULL THEN
      PERFORM public.cloud_validate_write(public.cloud_owner(NEW.public_key));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cloud_project_updated BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.cloud_project_update_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_agent_invite_seat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner uuid; v_key text;
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  v_owner:=public.cloud_owner(NEW.project_key);
  PERFORM public.cloud_require_write(v_owner);
  IF NEW.role='guest' OR NEW.expires_at<=now() THEN RETURN NEW; END IF;
  v_key:=public.agent_collaborator_identity_key(null,NEW.email);
  IF EXISTS(SELECT 1 FROM public.cloud_internal_identities(v_owner) WHERE identity_key=v_key) THEN RETURN NEW; END IF;
  PERFORM public.cloud_check_capacity(v_owner,'internal_users',1);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_agent_member_seat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner uuid; v_key text;
BEGIN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  v_owner:=public.cloud_owner(NEW.project_key);
  -- Transfer RPC temporarily clears the old owner; the AFTER guard validates the new sponsor.
  IF TG_OP='UPDATE' AND (NEW.is_owner IS DISTINCT FROM OLD.is_owner) THEN RETURN NEW; END IF;
  IF NEW.is_owner THEN v_owner:=NEW.user_id; END IF;
  PERFORM public.cloud_require_write(v_owner);
  IF NEW.role='guest' THEN RETURN NEW; END IF;
  v_key:=public.agent_collaborator_identity_key(NEW.user_id,null);
  IF EXISTS(SELECT 1 FROM public.cloud_internal_identities(v_owner) WHERE identity_key=v_key) THEN RETURN NEW; END IF;
  PERFORM public.cloud_check_capacity(v_owner,'internal_users',1);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_owner_capacity_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.cloud_enabled() AND NEW.is_owner THEN
    PERFORM public.cloud_check_capacity(NEW.user_id,'projects');
    PERFORM public.cloud_check_capacity(NEW.user_id,'internal_users');
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cloud_owner_capacity_guard AFTER INSERT OR UPDATE OF is_owner ON public.project_members
  FOR EACH ROW EXECUTE FUNCTION public.cloud_owner_capacity_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.agent_collaborator_has_seat(p_owner uuid,p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- Capacity stops additions, never revokes existing membership on downgrade.
  SELECT p_actor=p_owner OR EXISTS(SELECT 1 FROM public.project_members o JOIN public.project_members a
    ON a.project_key=o.project_key WHERE o.is_owner AND o.user_id=p_owner AND a.user_id=p_actor
    AND a.role IN ('admin','member'));
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.change_project_member_role(
  p_project_key text,p_actor_user_id uuid,p_target_user_id uuid,p_role text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_owner uuid; v_sponsor uuid; v_result jsonb;
BEGIN
  PERFORM 1 FROM public.projects WHERE public_key=p_project_key FOR UPDATE;
  v_owner:=public.cloud_owner(p_project_key);
  IF public.cloud_enabled() THEN
    FOR v_sponsor IN SELECT DISTINCT sponsor FROM unnest(ARRAY[v_owner,
      CASE WHEN p_role='owner' THEN p_target_user_id END]) s(sponsor) WHERE sponsor IS NOT NULL ORDER BY sponsor LOOP
      PERFORM public.cloud_require_write(v_sponsor);
    END LOOP;
  END IF;
  v_result:=public.change_project_member_role_unfenced(p_project_key,p_actor_user_id,p_target_user_id,p_role);
  IF p_role='owner' AND v_result->>'status'='updated' THEN
    PERFORM public.cloud_check_capacity(p_target_user_id,'projects');
    PERFORM public.cloud_check_capacity(p_target_user_id,'internal_users');
  END IF;
  RETURN v_result;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.cloud_audit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    PERFORM public.cloud_charge(public.cloud_owner(NEW.project_key),'product_audits',NEW.id);
  ELSIF (NEW.status='failed' AND OLD.status NOT IN ('completed','partial'))
    OR (NEW.status='cancelled' AND NEW.started_at IS NULL) THEN
    -- Refund the original owner's original window, even after renewal/transfer.
    UPDATE public.cloud_usage SET released=true WHERE resource='product_audits' AND resource_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cloud_audit_guard BEFORE INSERT OR UPDATE OF status ON public.audit_runs
  FOR EACH ROW EXECUTE FUNCTION public.cloud_audit_guard();
--> statement-breakpoint
CREATE FUNCTION public.cloud_workflow_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row jsonb; v_project text;
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  v_row:=to_jsonb(NEW);
  v_project:=coalesce(v_row->>'project_id',v_row->>'project_key');
  PERFORM public.cloud_validate_write(public.cloud_owner(v_project));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cloud_share_guard BEFORE INSERT ON public.feedback_shares
  FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE TRIGGER cloud_external_work_guard BEFORE INSERT ON public.comment_external_work
  FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE TRIGGER cloud_external_work_retry_guard BEFORE UPDATE OF lease_token ON public.comment_external_work
  FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE TRIGGER cloud_integration_guard BEFORE INSERT OR UPDATE ON public.project_integrations
  FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER cloud_repo_guard AFTER INSERT ON public.project_repo_configs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE TRIGGER cloud_repo_update_guard BEFORE UPDATE ON public.project_repo_configs
  FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE TRIGGER cloud_email_domain_guard BEFORE INSERT OR UPDATE ON public.project_email_domains
  FOR EACH ROW EXECUTE FUNCTION public.cloud_workflow_guard();
--> statement-breakpoint
CREATE FUNCTION public.cloud_entitlements(p_owner uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.billing_accounts%ROWTYPE; v_projects integer; v_users integer; v_writes boolean:=false;
BEGIN
  SELECT * INTO b FROM public.billing_accounts WHERE user_id=p_owner;
  SELECT count(*) INTO v_projects FROM public.project_members WHERE user_id=p_owner AND is_owner;
  SELECT count(*) INTO v_users FROM public.cloud_internal_identities(p_owner);
  BEGIN PERFORM public.cloud_validate_write(p_owner); v_writes:=true;
    EXCEPTION WHEN raise_exception THEN v_writes:=false; END;
  RETURN jsonb_build_object('mode',CASE WHEN public.cloud_enabled() THEN 'cloud' ELSE 'community' END,
    'plan',b.plan,'status',coalesce(b.subscription_status,'none'),'canWrite',v_writes,'trialUsed',coalesce(b.trial_used,false),
    'resetAt',b.period_end,'usage',jsonb_build_object('projects',v_projects,'internal_users',v_users,
    'comments',public.cloud_usage_count(p_owner,'comments'),'product_audits',public.cloud_usage_count(p_owner,'product_audits')),
    'limits',jsonb_build_object('projects',public.cloud_limit(p_owner,'projects'),
    'internal_users',public.cloud_limit(p_owner,'internal_users'),'comments',public.cloud_limit(p_owner,'comments'),
    'product_audits',public.cloud_limit(p_owner,'product_audits')));
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cloud_enabled(),public.cloud_owner(text),public.cloud_limit(uuid,text),
  public.cloud_usage_count(uuid,text),public.cloud_internal_identities(uuid),public.cloud_fail(uuid,text,integer),
  public.cloud_validate_write(uuid),public.cloud_require_write(uuid),public.cloud_check_capacity(uuid,text,integer),public.cloud_charge(uuid,text,uuid),
  public.cloud_comment_guard(),public.cloud_project_guard(),public.cloud_project_update_guard(),
  public.cloud_owner_capacity_guard(),public.cloud_audit_guard(),public.cloud_workflow_guard(),
  public.cloud_entitlements(uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.cloud_entitlements(uuid),public.cloud_owner(text),
  public.cloud_validate_write(uuid),public.cloud_require_write(uuid),public.cloud_check_capacity(uuid,text,integer) TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`

export const cloudWidgetEntitlementSql = `
CREATE OR REPLACE FUNCTION public.create_widget_agent_share(
  p_project text,
  p_actor uuid,
  p_page_url text,
  p_idempotency_key text,
  p_request_hash text,
  p_allowed_prices text[],
  p_share jsonb,
  p_comments uuid[]
)
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_owner uuid;
  v_is_owner boolean;
  v_status text;
  v_price text;
  v_requested uuid[];
  v_ids uuid[];
  v_share public.feedback_shares%ROWTYPE;
BEGIN
  IF p_page_url IS NULL OR p_page_url = ''
    OR p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$'
    OR p_request_hash !~ '^[0-9a-f]{64}$'
    OR cardinality(p_comments) IS NULL OR cardinality(p_comments) < 1 OR cardinality(p_comments) > 100 THEN
    RAISE EXCEPTION 'invalid_widget_agent_request';
  END IF;

  SELECT array_agg(DISTINCT requested.id ORDER BY requested.id)
    INTO v_requested FROM unnest(p_comments) requested(id);
  IF cardinality(v_requested) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  SELECT owner.user_id, actor.is_owner INTO v_owner, v_is_owner
    FROM public.project_members owner JOIN public.project_members actor ON actor.project_key = owner.project_key
    WHERE owner.project_key = p_project AND owner.is_owner AND actor.user_id = p_actor;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'project_access_denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_owner::text, 0));
  IF NOT v_is_owner AND NOT public.agent_collaborator_has_seat(v_owner, p_actor) THEN
    RAISE EXCEPTION 'seat_limit_reached';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'crrt-widget-agent:' || p_project || ':' || p_actor::text || ':' || p_idempotency_key, 0
  ));
  SELECT s.* INTO v_share FROM public.feedback_shares s
    WHERE s.project_id=p_project AND s.actor_user_id=p_actor AND s.idempotency_key=p_idempotency_key FOR UPDATE;
  IF v_share.id IS NOT NULL THEN
    IF v_share.request_hash IS DISTINCT FROM p_request_hash THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    RETURN NEXT v_share;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  SELECT array_agg(eligible.id ORDER BY eligible.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c
      WHERE c.id=ANY(p_comments) AND c.project_id=p_project AND c.url=p_page_url
        AND c.visibility='shared' AND c.status IN ('pending','approved')
        AND coalesce(c.implementation_status,'unassigned') NOT IN ('done','ready_for_testing')
      ORDER BY c.id FOR UPDATE
  ) eligible;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  -- Match existing feedback mutations: workflow/comment locks precede billing.
  PERFORM public.cloud_validate_write(v_owner);

  UPDATE public.comments c SET status='approved',updated_at=now()
    WHERE c.id=ANY(v_ids) AND c.project_id=p_project AND c.status='pending';
  INSERT INTO public.feedback_shares(
    project_id,scope_type,scope_page_url,slug,access_token_hash,access_token_ciphertext,
    created_by,actor_user_id,idempotency_key,request_hash,expires_at
  ) VALUES(
    p_project,'selection',p_page_url,p_share->>'slug',p_share->>'access_token_hash',
    p_share->>'access_token_ciphertext','reviewer',p_actor,p_idempotency_key,p_request_hash,
    (p_share->>'expires_at')::timestamptz
  ) RETURNING * INTO v_share;
  INSERT INTO public.feedback_share_items(share_id,comment_id) SELECT v_share.id,unnest(v_ids);
  INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
    VALUES(v_share.id,'reviewer',p_actor::text,'share.created',
      jsonb_build_object('scopeType','selection','commentCount',cardinality(v_ids),'source','widget'));
  RETURN NEXT v_share;
END;
$$;
--> statement-breakpoint
`

export const cloudImportSql = `
CREATE FUNCTION public.import_cloud_feedback(p_actor uuid,p_project text,p_name text,p_comments jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner uuid; v_comment jsonb; v_id uuid; v_existing public.comments%ROWTYPE; v_imported integer:=0; v_screenshots jsonb:='[]';
BEGIN
  IF p_actor IS NULL OR p_project IS NULL OR p_project !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    OR length(p_project)>63 OR nullif(trim(p_name),'') IS NULL OR length(p_name)>80
    OR jsonb_typeof(p_comments) IS DISTINCT FROM 'array' OR jsonb_array_length(p_comments)>50 THEN
    RAISE EXCEPTION 'invalid_import';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-project-claim:' || p_project,0));
  v_owner:=public.cloud_owner(p_project);
  IF v_owner IS NULL THEN
    PERFORM public.cloud_require_write(p_actor);
    PERFORM public.claim_project(p_actor,p_project,p_name);
    v_owner:=public.cloud_owner(p_project);
  END IF;
  IF v_owner IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'forbidden'; END IF;
  FOR v_comment IN SELECT value FROM jsonb_array_elements(p_comments) LOOP
    v_id:=(v_comment->>'id')::uuid;
    SELECT * INTO v_existing FROM public.comments WHERE id=v_id;
    IF FOUND THEN
      IF v_existing.project_id IS DISTINCT FROM p_project OR v_existing.created_by_user_id IS DISTINCT FROM p_actor THEN
        RAISE EXCEPTION 'import_id_conflict';
      END IF;
      -- Retries may repair only the canonical admitted screenshot. Never upload
      -- new formats/assets for an existing ID, or write storage after expiry.
      IF v_existing.screenshot_storage_path IS NOT NULL AND
        v_existing.screenshot_storage_path = v_comment->>'screenshotStoragePath' THEN
        -- Mixed retry/new batches keep owner-before-billing admission order.
        PERFORM public.cloud_require_write(v_owner);
        v_screenshots:=v_screenshots || jsonb_build_array(jsonb_build_object('id',v_id,'path',v_existing.screenshot_storage_path));
      END IF;
      CONTINUE;
    END IF;
    -- The INSERT trigger validates and locks quota admission before billing.
    IF nullif(trim(v_comment->>'body'),'') IS NULL OR length(v_comment->>'body')>5000
      OR nullif(v_comment->>'pageUrl','') IS NULL OR nullif(v_comment->>'selector','') IS NULL THEN
      RAISE EXCEPTION 'invalid_import';
    END IF;
    INSERT INTO public.comments(id,project_id,source,created_by_user_id,url,page_hostname,x,y,element,
      comment,created_by,author_name,status,implementation_status,screenshot_storage_path,target_type,anchor)
    VALUES(v_id,p_project,'extension',p_actor,v_comment->>'pageUrl',v_comment->>'pageHostname',
      (v_comment->>'x')::float8,(v_comment->>'y')::float8,v_comment->>'selector',v_comment->>'body',
      'extension',v_comment->>'authorName',CASE WHEN v_comment->>'reviewStatus'='accepted' THEN 'approved'
        WHEN v_comment->>'reviewStatus'='rejected' THEN 'rejected' ELSE 'pending' END,
      CASE WHEN v_comment->>'reviewStatus'='accepted' THEN 'done' ELSE 'unassigned' END,
      v_comment->>'screenshotStoragePath',coalesce(v_comment->>'targetType','element_point'),v_comment->'anchor');
    IF v_comment->>'screenshotStoragePath' IS NOT NULL THEN
      v_screenshots:=v_screenshots || jsonb_build_array(jsonb_build_object('id',v_id,'path',v_comment->>'screenshotStoragePath'));
    END IF;
    v_imported:=v_imported+1;
  END LOOP;
  RETURN jsonb_build_object('projectId',p_project,'imported',v_imported,'screenshots',v_screenshots);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.import_cloud_feedback(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.import_cloud_feedback(uuid,text,text,jsonb) TO service_role;
`

export const cloudInviteReservationSql = `
DROP TRIGGER IF EXISTS zz_enforce_agent_invite_seat ON public.project_invites;
--> statement-breakpoint
CREATE TRIGGER zz_enforce_agent_invite_seat BEFORE INSERT OR UPDATE OF project_key,email,role,expires_at
  ON public.project_invites FOR EACH ROW EXECUTE FUNCTION public.enforce_agent_invite_seat();
`;

export const cloudInviteExpirySql = agentCollaboratorSeatsUpgradeSql
  .slice(agentCollaboratorSeatsUpgradeSql.indexOf('CREATE OR REPLACE FUNCTION public.accept_project_invite_with_seat('),
    agentCollaboratorSeatsUpgradeSql.indexOf('CREATE OR REPLACE FUNCTION public.create_widget_agent_share('))
  .replace('  DELETE FROM public.project_invites i WHERE',
    "  IF v_invite.expires_at<=now() THEN RAISE EXCEPTION 'not_found'; END IF;\n  DELETE FROM public.project_invites i WHERE")

// Inbox assignment shares the project-first fence used by membership changes.
export const inboxBulkAssignmentSql = `
CREATE FUNCTION public.assign_actor_inbox_feedback(p_actor uuid, p_project text, p_ids uuid[], p_visibility text)
RETURNS TABLE(id uuid) LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_role text;
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key=p_project FOR SHARE;
  SELECT m.role INTO v_role FROM public.project_members m WHERE m.project_key=p_project AND m.user_id=p_actor;
  -- All current members may create feedback, including guests in a private
  -- admins-only project; reading/managing existing feedback is a separate gate.
  IF v_role IS NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_visibility IS NULL OR p_visibility NOT IN ('shared','internal') THEN RAISE EXCEPTION 'invalid_visibility'; END IF;
  RETURN QUERY UPDATE public.comments c SET project_id=p_project,
    visibility=CASE WHEN v_role='guest' THEN 'shared' ELSE p_visibility END, updated_at=now()
    WHERE c.id=ANY(p_ids) AND c.source='extension' AND c.created_by_user_id=p_actor AND c.project_id IS NULL
    RETURNING c.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.assign_actor_inbox_feedback(uuid,text,uuid[],text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.assign_actor_inbox_feedback(uuid,text,uuid[],text) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// Retained independently of users/projects: interrupted or late storage writes
// must remain eligible for cleanup, and a deleted local UUID cannot resurrect.
export const deletedExtensionFeedback = pgTable('deleted_extension_feedback', {
  id: uuid('id').primaryKey(),
  actorId: uuid('actor_id'),
  screenshotStoragePath: text('screenshot_storage_path'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
  cleanupPending: boolean('cleanup_pending').notNull().default(true),
  cleanupAfter: timestamp('cleanup_after', { withTimezone: true }).notNull().defaultNow(),
}, t => ({ sweep: index('deleted_extension_feedback_sweep').on(t.cleanupAfter, t.id).where(sql`${t.cleanupPending}`) })).enableRLS()

// Only live comments retain upload windows; deletion copies the final deadline.
export const extensionScreenshotUploadWindows = pgTable('extension_screenshot_upload_windows', {
  commentId: uuid('comment_id').primaryKey().references(() => comments.id, {onDelete:'cascade'}),
  expiresAt: timestamp('expires_at', {withTimezone:true}).notNull(),
}).enableRLS()

// Override the inherited 0040 RPC in 0041; both single and bulk callers enter
// owner quota admission before UPDATE acquires any comment row locks.
export const cloudInboxAssignmentSql = inboxBulkAssignmentSql
  .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
  .replace('  RETURN QUERY UPDATE', '  PERFORM public.cloud_require_write(public.cloud_owner(p_project));\n  RETURN QUERY UPDATE')

export const extensionScreenshotLifecycleSql = `
CREATE FUNCTION public.record_deleted_extension_feedback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.source='extension' THEN
    INSERT INTO public.deleted_extension_feedback(id,actor_id,screenshot_storage_path,cleanup_after)
      VALUES(OLD.id,OLD.created_by_user_id,OLD.screenshot_storage_path,
        greatest(now(),coalesce((SELECT expires_at + interval '15 minutes' FROM public.extension_screenshot_upload_windows
          WHERE comment_id=OLD.id),now())));
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER record_deleted_extension_feedback BEFORE DELETE ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.record_deleted_extension_feedback();
--> statement-breakpoint
CREATE FUNCTION public.reject_deleted_feedback_reuse() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.deleted_extension_feedback WHERE id=NEW.id) THEN
    RAISE EXCEPTION 'feedback_deleted';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- AFTER INSERT also observes a concurrent DELETE after a unique-index wait.
CREATE TRIGGER reject_deleted_feedback_reuse AFTER INSERT ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.reject_deleted_feedback_reuse();
--> statement-breakpoint
CREATE FUNCTION public.delete_actor_extension_feedback(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_path text;
BEGIN
  DELETE FROM public.comments WHERE id=p_id AND source='extension' AND created_by_user_id=p_actor
    RETURNING screenshot_storage_path INTO v_path;
  IF FOUND THEN RETURN jsonb_build_object('path',v_path); END IF;
  SELECT screenshot_storage_path INTO v_path FROM public.deleted_extension_feedback WHERE id=p_id AND actor_id=p_actor;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('path',v_path);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.get_deleted_extension_feedback(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE sql SET search_path = '' AS $$
  SELECT jsonb_build_object('path',screenshot_storage_path) FROM public.deleted_extension_feedback WHERE id=p_id AND actor_id=p_actor
$$;
--> statement-breakpoint
CREATE FUNCTION public.register_extension_screenshot_upload(p_actor uuid,p_id uuid,p_path text,p_expires timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF p_expires IS NULL OR p_expires<=now() OR p_expires>now()+interval '3 hours' THEN RAISE EXCEPTION 'invalid_upload_expiry'; END IF;
  -- Same row-first order as DELETE. The upload window commits before deletion
  -- can copy its deadline, and registration cannot succeed after deletion.
  PERFORM 1 FROM public.comments WHERE id=p_id AND source='extension' AND created_by_user_id=p_actor
    AND screenshot_storage_path=p_path FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'feedback_deleted'; END IF;
  INSERT INTO public.extension_screenshot_upload_windows(comment_id,expires_at) VALUES(p_id,p_expires)
    ON CONFLICT(comment_id) DO UPDATE SET expires_at=greatest(extension_screenshot_upload_windows.expires_at,EXCLUDED.expires_at);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_deleted_extension_feedback(),public.reject_deleted_feedback_reuse(),
  public.delete_actor_extension_feedback(uuid,uuid),public.get_deleted_extension_feedback(uuid,uuid),
  public.register_extension_screenshot_upload(uuid,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.delete_actor_extension_feedback(uuid,uuid),public.get_deleted_extension_feedback(uuid,uuid),
  public.register_extension_screenshot_upload(uuid,uuid,text,timestamptz) TO service_role;
`;

// No comment/user FK: cleanup references must survive deletion and account cascades.
export const extensionImageCleanupJobs = pgTable('extension_image_cleanup_jobs', {
  storagePath: text('storage_path').primaryKey(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  dueIdx: index('extension_image_cleanup_jobs_due_idx').on(t.nextAttemptAt, t.storagePath),
  attemptsCheck: check('extension_image_cleanup_jobs_attempts_check', sql`${t.attempts} >= 0`),
})).enableRLS()

// Files in the public bucket. Kept apart from the private queue, whose earlier workers would take these
// jobs for private paths. The worker decides which file, if any, an image URL stands for.
export const publicImageCleanupJobs = pgTable('public_image_cleanup_jobs', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  projectId: text('project_id').notNull(),
  imageUrl: text('image_url').notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  dueIdx: index('public_image_cleanup_jobs_due_idx').on(t.nextAttemptAt),
  attemptsCheck: check('public_image_cleanup_jobs_attempts_check', sql`${t.attempts} >= 0`),
})).enableRLS()

export const publicImageCleanupSql = `
GRANT ALL ON public.public_image_cleanup_jobs TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.enqueue_public_image_cleanup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.public_image_cleanup_jobs (project_id, image_url) VALUES (OLD.project_id, OLD.image_url);
  RETURN OLD;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enqueue_public_image_cleanup() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.enqueue_public_image_cleanup() TO service_role;
--> statement-breakpoint
CREATE TRIGGER comments_public_image_cleanup AFTER DELETE ON public.comments
FOR EACH ROW WHEN (OLD.project_id IS NOT NULL AND OLD.image_url LIKE '%/storage/v1/object/public/feedback-images/%')
EXECUTE FUNCTION public.enqueue_public_image_cleanup();
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// The worker alone decides which image URLs are ours, so queue them all.
export const publicImageCleanupTriggerSql = `
CREATE OR REPLACE TRIGGER comments_public_image_cleanup AFTER DELETE ON public.comments
FOR EACH ROW WHEN (OLD.project_id IS NOT NULL AND OLD.image_url IS NOT NULL)
EXECUTE FUNCTION public.enqueue_public_image_cleanup();
`

export const extensionImageCleanupSql = `
CREATE FUNCTION public.enqueue_extension_image_cleanup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.extension_image_cleanup_jobs (storage_path)
  VALUES (OLD.screenshot_storage_path) ON CONFLICT (storage_path) DO NOTHING;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_extension_image_cleanup() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER comments_extension_image_cleanup AFTER DELETE ON public.comments
FOR EACH ROW WHEN (OLD.source = 'extension' AND OLD.screenshot_storage_path IS NOT NULL)
EXECUTE FUNCTION public.enqueue_extension_image_cleanup();
`;

// Additive widget-only helpers preserve older dashboard and widget callers.
export const approvedWidgetHandoffSql = `
CREATE FUNCTION public.read_approved_widget_comment(p_project text, p_actor uuid, p_comment uuid, p_capability text)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_role text;
BEGIN
  v_role := public.lock_feedback_actor(p_project,p_actor,p_capability);
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project
    AND c.visibility='shared' AND c.status='approved' FOR SHARE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.begin_approved_widget_tracker_dispatch(p_project text,p_actor uuid,p_comment uuid,p_lease uuid,p_work uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'integrations:send');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  PERFORM 1 FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project AND c.status='approved' AND c.visibility='shared' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_work IS NULL THEN
    IF NOT public.mark_comment_github_issue_uncertain(p_comment,p_project,p_lease) THEN RETURN false; END IF;
    UPDATE public.comments SET github_issue_lease_expires_at='infinity'::timestamptz
      WHERE id=p_comment AND project_id=p_project AND github_issue_lease_token=p_lease;
    RETURN true;
  END IF;
  UPDATE public.comment_external_work w SET uncertain_at=now(),lease_expires_at='infinity'::timestamptz,updated_at=now()
    WHERE w.id=p_work AND w.comment_id=p_comment AND w.project_id=p_project AND w.state='creating'
      AND w.lease_token=p_lease AND w.uncertain_at IS NULL AND w.lease_expires_at>clock_timestamp();
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.create_approved_widget_agent_share(
  p_project text,
  p_actor uuid,
  p_page_url text,
  p_idempotency_key text,
  p_request_hash text,
  p_allowed_prices text[],
  p_share jsonb,
  p_comments uuid[]
)
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_owner uuid;
  v_is_owner boolean;
  v_status text;
  v_price text;
  v_requested uuid[];
  v_ids uuid[];
  v_share public.feedback_shares%ROWTYPE;
BEGIN
  IF p_page_url IS NULL OR p_page_url = ''
    OR p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$'
    OR p_request_hash !~ '^[0-9a-f]{64}$'
    OR cardinality(p_comments) IS NULL OR cardinality(p_comments) < 1 OR cardinality(p_comments) > 100
    OR cardinality(p_allowed_prices) IS NULL OR cardinality(p_allowed_prices) < 1 THEN
    RAISE EXCEPTION 'invalid_widget_agent_request';
  END IF;

  SELECT array_agg(DISTINCT requested.id ORDER BY requested.id)
    INTO v_requested FROM unnest(p_comments) requested(id);
  IF cardinality(v_requested) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  SELECT owner.user_id, actor.is_owner INTO v_owner, v_is_owner
    FROM public.project_members owner JOIN public.project_members actor ON actor.project_key = owner.project_key
    WHERE owner.project_key = p_project AND owner.is_owner AND actor.user_id = p_actor;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'project_access_denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-agent-seats:' || v_owner::text, 0));
  IF NOT v_is_owner AND NOT public.agent_collaborator_has_seat(v_owner, p_actor) THEN
    RAISE EXCEPTION 'seat_limit_reached';
  END IF;

  SELECT b.subscription_status,b.price_id INTO v_status,v_price
    FROM public.billing_accounts b WHERE b.user_id=v_owner FOR SHARE;
  IF v_status IS NULL OR v_status NOT IN ('active','trialing') OR v_price IS NULL OR NOT (v_price=ANY(p_allowed_prices)) THEN
    IF v_is_owner THEN RAISE EXCEPTION 'upgrade_required'; END IF;
    RAISE EXCEPTION 'owner_upgrade_required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'crrt-widget-agent:' || p_project || ':' || p_actor::text || ':' || p_idempotency_key, 0
  ));
  SELECT s.* INTO v_share FROM public.feedback_shares s
    WHERE s.project_id=p_project AND s.actor_user_id=p_actor AND s.idempotency_key=p_idempotency_key FOR UPDATE;
  IF v_share.id IS NOT NULL AND v_share.request_hash IS DISTINCT FROM p_request_hash THEN
    RAISE EXCEPTION 'idempotency_conflict';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  SELECT array_agg(eligible.id ORDER BY eligible.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c
      WHERE c.id=ANY(p_comments) AND c.project_id=p_project AND c.url=p_page_url
        AND c.visibility='shared' AND c.status='approved'
        AND coalesce(c.implementation_status,'unassigned') NOT IN ('done','ready_for_testing')
      ORDER BY c.id FOR UPDATE
  ) eligible;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(p_comments) THEN RAISE EXCEPTION 'invalid_selection'; END IF;

  IF v_share.id IS NOT NULL THEN
    RETURN NEXT v_share;
    RETURN;
  END IF;
  INSERT INTO public.feedback_shares(
    project_id,scope_type,scope_page_url,slug,access_token_hash,access_token_ciphertext,
    created_by,actor_user_id,idempotency_key,request_hash,expires_at
  ) VALUES(
    p_project,'selection',p_page_url,p_share->>'slug',p_share->>'access_token_hash',
    p_share->>'access_token_ciphertext','reviewer',p_actor,p_idempotency_key,p_request_hash,
    (p_share->>'expires_at')::timestamptz
  ) RETURNING * INTO v_share;
  INSERT INTO public.feedback_share_items(share_id,comment_id) SELECT v_share.id,unnest(v_ids);
  INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
    VALUES(v_share.id,'reviewer',p_actor::text,'share.created',
      jsonb_build_object('scopeType','selection','commentCount',cardinality(v_ids),'source','widget'));
  RETURN NEXT v_share;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_approved_widget_comment(text,uuid,uuid,text), public.begin_approved_widget_tracker_dispatch(text,uuid,uuid,uuid,uuid), public.create_approved_widget_agent_share(text,uuid,text,text,text,text[],jsonb,uuid[]) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.read_approved_widget_comment(text,uuid,uuid,text), public.begin_approved_widget_tracker_dispatch(text,uuid,uuid,uuid,uuid), public.create_approved_widget_agent_share(text,uuid,text,text,text,text[],jsonb,uuid[]) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`;

// Appended to the generated Storybook migration; Supabase remains the runtime layer.
export const storybookSql = `
CREATE FUNCTION public.claim_storybook_pairing(p_hash text, p_client jsonb)
RETURNS SETOF public.storybook_connections LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_row public.storybook_connections%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.storybook_connections WHERE code_hash=p_hash;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_pairing'; END IF;
  PERFORM public.lock_feedback_actor(v_row.project_key,v_row.created_by,'feedback:read');
  IF NOT EXISTS (SELECT 1 FROM public.project_members WHERE project_key=v_row.project_key AND user_id=v_row.created_by AND is_owner) THEN
    RAISE EXCEPTION 'access_denied';
  END IF;
  SELECT * INTO v_row FROM public.storybook_connections WHERE code_hash=p_hash FOR UPDATE;
  IF v_row.expires_at <= clock_timestamp() OR v_row.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'invalid_pairing'; END IF;
  IF v_row.claimed_at IS NULL THEN
    UPDATE public.storybook_connections SET claimed_at=clock_timestamp(),client=p_client WHERE id=v_row.id RETURNING * INTO v_row;
  END IF;
  RETURN NEXT v_row;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.create_storybook_comment(p_connection uuid,p_actor uuid,p_origin text,p_token_hash text,p_comment jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_project text; v_id uuid;
BEGIN
  SELECT project_key INTO v_project FROM public.storybook_connections WHERE id=p_connection;
  PERFORM public.lock_feedback_actor(v_project,p_actor,'feedback:read');
  PERFORM 1 FROM public.storybook_connections WHERE id=p_connection AND claimed_at IS NOT NULL AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'access_denied'; END IF;
  PERFORM 1 FROM public.widget_auth_sessions WHERE token_hash=p_token_hash AND user_id=p_actor AND project_key=v_project
    AND storybook_connection_id=p_connection AND origin=p_origin AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_expired'; END IF;
  INSERT INTO public.comments(project_id,source,visibility,url,x,y,element,comment,status,implementation_status,created_by,created_by_user_id,author_name)
  VALUES(v_project,'widget','shared',p_comment->>'pageUrl',(p_comment->>'x')::float8,(p_comment->>'y')::float8,
    p_comment->>'selector',p_comment->>'body','pending','unassigned','public',p_actor,p_comment->>'authorName') RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.claim_storybook_pairing(text,jsonb), public.create_storybook_comment(uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.claim_storybook_pairing(text,jsonb), public.create_storybook_comment(uuid,uuid,text,text,jsonb) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`;

// Transaction fences included with the Storybook schema in migration 0042.
export const storybookFencesSql = String.raw`
CREATE FUNCTION public.create_storybook_comment_snapshot(p_connection uuid,p_actor uuid,p_origin text,p_token_hash text,p_comment jsonb)
RETURNS SETOF public.comments LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_project text; v_origins text[]; v_hostname text; v_id uuid;
BEGIN
  SELECT project_key INTO v_project FROM public.storybook_connections WHERE id=p_connection;
  PERFORM public.lock_feedback_actor(v_project,p_actor,'feedback:read');
  SELECT allowed_origins INTO v_origins FROM public.projects WHERE public_key=v_project;
  -- The session stores a canonical origin. Parse its host without losing IPv6
  -- brackets; domain matching uses the same exact/subdomain rule as origins.ts.
  v_hostname := (regexp_match(p_origin,'^https?://(\[[^]]+\]|[^/:?#]+)(:[0-9]+)?$'))[1];
  IF v_hostname IS NULL OR NOT (cardinality(v_origins)=0 OR EXISTS (
    SELECT 1 FROM unnest(v_origins) d WHERE v_hostname=d OR right(v_hostname,length(d)+1)='.' || d
  )) THEN RAISE EXCEPTION 'access_denied'; END IF;
  v_id := public.create_storybook_comment(p_connection,p_actor,p_origin,p_token_hash,p_comment);
  -- Return the insertion snapshot while the row is still private to this
  -- transaction; never reload it after another actor can make it internal.
  RETURN QUERY SELECT c.* FROM public.comments c WHERE c.id=v_id;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.manage_storybook_connections(p_project text,p_actor uuid,p_connection uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_id uuid; v_connections jsonb;
BEGIN
  -- Ownership transfers/removals take the project's UPDATE lock. Hold SHARE
  -- from authorization through the read or mutation, preserving that order.
  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:read');
  IF NOT EXISTS (SELECT 1 FROM public.project_members WHERE project_key=p_project AND user_id=p_actor AND is_owner) THEN
    RAISE EXCEPTION 'access_denied';
  END IF;
  IF p_connection IS NULL THEN
    SELECT coalesce(jsonb_agg(entry.value ORDER BY entry.created_at DESC,entry.id DESC),'[]'::jsonb) INTO v_connections FROM (
      SELECT c.id,c.created_at,jsonb_build_object('id',c.id,'project_key',c.project_key,'created_by',c.created_by,
        'expires_at',c.expires_at,'claimed_at',c.claimed_at,'revoked_at',c.revoked_at) AS value
      FROM public.storybook_connections c WHERE c.project_key=p_project ORDER BY c.created_at DESC,c.id DESC LIMIT 50
    ) entry;
    RETURN jsonb_build_object('connections',v_connections);
  END IF;
  UPDATE public.storybook_connections SET revoked_at=clock_timestamp() WHERE id=p_connection AND project_key=p_project RETURNING id INTO v_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'access_denied'; END IF;
  RETURN jsonb_build_object('revoked',true);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.create_storybook_comment_snapshot(uuid,uuid,text,text,jsonb), public.manage_storybook_connections(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.create_storybook_comment_snapshot(uuid,uuid,text,text,jsonb), public.manage_storybook_connections(text,uuid,uuid) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`;

// Append to the generated migration. Snapshot all auth users once, including
// people who have never opened Billing; future billing accounts default to free.
export const legacyBillingSql = `
-- Backfilled placeholders must not prevent deleting a previously unbilled user.
-- Preserve Stripe history and fence in-flight billing operations with the lease.
CREATE FUNCTION public.delete_unbilled_legacy_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.billing_accounts WHERE user_id=OLD.id AND is_legacy
    AND customer_id IS NULL AND subscription_id IS NULL AND price_id IS NULL
    AND checkout_session_id IS NULL AND checkout_payload IS NULL
    AND plan IS NULL AND subscription_status IS NULL AND NOT trial_used
    AND period_start IS NULL AND period_end IS NULL AND grace_until IS NULL
    AND NOT cancel_at_period_end
    AND (lock_token IS NULL OR lock_expires_at<=clock_timestamp());
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER delete_unbilled_legacy_account BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.delete_unbilled_legacy_account();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.delete_unbilled_legacy_account() FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
INSERT INTO public.billing_accounts(user_id,is_legacy)
  SELECT id,true FROM auth.users
  ON CONFLICT (user_id) DO UPDATE SET is_legacy=true;
--> statement-breakpoint
CREATE FUNCTION public.cloud_effective_account(p_owner uuid) RETURNS SETOF public.billing_accounts
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.billing_accounts%ROWTYPE;
BEGIN
  SELECT * INTO b FROM public.billing_accounts WHERE user_id=p_owner;
  IF NOT FOUND THEN RETURN; END IF;
  IF b.is_legacy AND NOT coalesce(
    b.plan IN ('pro','studio') AND b.period_start<=now() AND b.period_end>now()
    AND (b.subscription_status IN ('active','trialing')
      OR (b.subscription_status='past_due' AND b.grace_until>now())),false) THEN
    b.plan:='pro';
    b.subscription_status:='legacy';
    b.period_start:=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    b.period_end:=(date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC';
  END IF;
  RETURN NEXT b;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cloud_effective_account(uuid) FROM PUBLIC,anon,authenticated;
` + cloudPlansSql.split('--> statement-breakpoint')
  .filter(statement => /CREATE FUNCTION public\.(cloud_limit|cloud_usage_count|cloud_fail|cloud_validate_write|cloud_charge|cloud_entitlements)\(/.test(statement))
  .map(statement => statement
    .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replaceAll('FROM public.billing_accounts WHERE user_id=p_owner', 'FROM public.cloud_effective_account(p_owner)')
    .replace('JOIN public.billing_accounts b ON b.user_id=u.owner_id', 'JOIN public.cloud_effective_account(p_owner) b ON b.user_id=u.owner_id')
    .replace('SELECT * INTO b FROM public.cloud_effective_account(p_owner) FOR SHARE;',
      'PERFORM 1 FROM public.billing_accounts WHERE user_id=p_owner FOR SHARE;\n  SELECT * INTO b FROM public.cloud_effective_account(p_owner);')
    .replace("b.subscription_status IN ('active','trialing')", "b.subscription_status IN ('active','trialing','legacy')")
    .replace("'plan',b.plan,", "'isLegacy',coalesce(b.is_legacy,false),'plan',b.plan,")
  ).join('\n--> statement-breakpoint\n') + `
--> statement-breakpoint
` + approvedWidgetHandoffSql.slice(approvedWidgetHandoffSql.indexOf('CREATE FUNCTION public.create_approved_widget_agent_share('))
  .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
  .replace('  v_status text;\n  v_price text;', '  v_billing public.billing_accounts%ROWTYPE;')
  .replace(/  SELECT b.subscription_status,b.price_id INTO v_status,v_price[\s\S]*?  END IF;/, `
  -- Only the trusted service-role caller supplies the Community sentinel.
  -- Cloud Agent eligibility remains enforced independently of quota activation.
  IF p_allowed_prices IS DISTINCT FROM ARRAY['community']::text[] THEN
    PERFORM 1 FROM public.billing_accounts WHERE user_id=v_owner FOR SHARE;
    SELECT * INTO v_billing FROM public.cloud_effective_account(v_owner);
    IF NOT coalesce(v_billing.is_legacy,false) AND NOT coalesce(
      v_billing.plan IN ('pro','studio') AND v_billing.price_id=ANY(p_allowed_prices)
      AND v_billing.period_start<=now() AND v_billing.period_end>now()
      AND (v_billing.subscription_status IN ('active','trialing')
        OR (v_billing.subscription_status='past_due' AND v_billing.grace_until>now())),false) THEN
      IF v_is_owner THEN RAISE EXCEPTION 'upgrade_required'; END IF;
      RAISE EXCEPTION 'owner_upgrade_required';
    END IF;
  END IF;`)
  + `
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`;

// Annual payment periods retain monthly usage allowances, anchored in UTC to
// Stripe's period start. Derive every boundary from the original anchor so a
// Jan 31 subscription returns to Mar 31 after February's shorter month.
export const yearlyBillingWindowsSql = `
CREATE FUNCTION public.cloud_usage_window(p_start timestamptz,p_end timestamptz,p_now timestamptz DEFAULT now())
RETURNS TABLE(window_start timestamptz,window_end timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $$
DECLARE v_months integer; v_start timestamptz;
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_now<p_start OR p_now>=p_end THEN RETURN; END IF;
  -- The supported single-month periods (including clipped month ends and DST)
  -- and 14-day trials fit within 32 days. Preserve their trusted boundaries.
  IF p_end<=p_start+interval '32 days' THEN
    RETURN QUERY SELECT p_start,p_end;
    RETURN;
  END IF;
  v_months:=(extract(year FROM p_now)::integer-extract(year FROM p_start)::integer)*12
    +extract(month FROM p_now)::integer-extract(month FROM p_start)::integer;
  v_start:=p_start+make_interval(months=>v_months);
  IF v_start>p_now THEN
    v_months:=v_months-1;
    v_start:=p_start+make_interval(months=>v_months);
  END IF;
  RETURN QUERY SELECT v_start,least(p_end,p_start+make_interval(months=>v_months+1));
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.cloud_usage_count(p_owner uuid,p_resource text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::integer FROM public.cloud_usage u JOIN public.cloud_effective_account(p_owner) b ON b.user_id=u.owner_id
    CROSS JOIN LATERAL public.cloud_usage_window(b.period_start,b.period_end) w
    WHERE u.owner_id=p_owner AND u.resource=p_resource AND NOT u.released AND u.window_start=w.window_start;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.cloud_charge(p_owner uuid,p_resource text,p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.cloud_enabled() THEN RETURN; END IF;
  PERFORM public.cloud_require_write(p_owner);
  IF EXISTS(SELECT 1 FROM public.cloud_usage WHERE resource=p_resource AND resource_id=p_id) THEN RETURN; END IF;
  PERFORM public.cloud_check_capacity(p_owner,p_resource,1);
  INSERT INTO public.cloud_usage(resource_id,resource,owner_id,window_start,window_end)
    SELECT p_id,p_resource,b.user_id,w.window_start,w.window_end FROM public.cloud_effective_account(p_owner) b
      CROSS JOIN LATERAL public.cloud_usage_window(b.period_start,b.period_end) w WHERE b.user_id=p_owner;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cloud_usage_window(timestamptz,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
` + ['cloud_fail', 'cloud_entitlements'].map(name => {
  const source = cloudPlansSql.match(new RegExp('CREATE FUNCTION public\\.' + name + '\\([\\s\\S]*?\\n\\$\\$;'))![0]
  return source.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replaceAll('FROM public.billing_accounts WHERE user_id=p_owner', 'FROM public.cloud_effective_account(p_owner)')
    .replace("'plan',b.plan,", "'isLegacy',coalesce(b.is_legacy,false),'plan',b.plan,")
    .replace('(SELECT period_end FROM public.cloud_effective_account(p_owner))',
      '(SELECT w.window_end FROM public.cloud_effective_account(p_owner) b CROSS JOIN LATERAL public.cloud_usage_window(b.period_start,b.period_end) w WHERE b.user_id=p_owner)')
    .replace("'resetAt',b.period_end", "'resetAt',(SELECT w.window_end FROM public.cloud_usage_window(b.period_start,b.period_end) w)")
}).join('\n--> statement-breakpoint\n') + `
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`

// Replaces the Storybook insertion function after 0042 so private feedback can
// atomically reference the screenshot uploaded by the API.
export const storybookScreenshotSql = `
CREATE OR REPLACE FUNCTION public.create_storybook_comment(p_connection uuid,p_actor uuid,p_origin text,p_token_hash text,p_comment jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_project text; v_id uuid;
BEGIN
  SELECT project_key INTO v_project FROM public.storybook_connections WHERE id=p_connection;
  PERFORM public.lock_feedback_actor(v_project,p_actor,'feedback:read');
  PERFORM 1 FROM public.storybook_connections WHERE id=p_connection AND claimed_at IS NOT NULL AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'access_denied'; END IF;
  PERFORM 1 FROM public.widget_auth_sessions WHERE token_hash=p_token_hash AND user_id=p_actor AND project_key=v_project
    AND storybook_connection_id=p_connection AND origin=p_origin AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_expired'; END IF;
  INSERT INTO public.comments(project_id,source,visibility,url,x,y,element,comment,status,implementation_status,created_by,created_by_user_id,author_name,screenshot_storage_path)
  VALUES(v_project,'widget','shared',p_comment->>'pageUrl',(p_comment->>'x')::float8,(p_comment->>'y')::float8,
    p_comment->>'selector',p_comment->>'body','pending','unassigned','public',p_actor,p_comment->>'authorName',p_comment->>'screenshotStoragePath') RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`;

// MCP is a credential boundary over existing CRRT identities and permissions.
// No Supabase session or raw OAuth credential is persisted in these tables.
export const mcpClients = pgTable('mcp_clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({ redirects: check('mcp_clients_redirects', sql`cardinality(${t.redirectUris}) between 1 and 5`) })).enableRLS()

export const mcpCodes = pgTable('mcp_codes', {
  hash: text('hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull().references(() => mcpClients.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  challenge: text('challenge').notNull(),
  stateHash: text('state_hash').notNull(),
  scope: text('scope').notNull().default('crrt:read'),
  resource: text('resource').notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  expiry: index('mcp_codes_expiry').on(t.expiresAt),
  hashCheck: check('mcp_codes_hash', sql`${t.hash} ~ '^[0-9a-f]{64}$' and ${t.stateHash} ~ '^[0-9a-f]{64}$'`),
  scopeCheck: check('mcp_codes_scope', sql`${t.scope} in ('crrt:read','crrt:read crrt:implement','crrt:read crrt:review','crrt:read crrt:implement crrt:review','crrt:read crrt:implement crrt:review crrt:dashboard')`),
  challengeCheck: check('mcp_codes_challenge', sql`${t.challenge} ~ '^[A-Za-z0-9_-]{43}$'`),
  lifetime: check('mcp_codes_lifetime', sql`${t.expiresAt} > ${t.createdAt} and ${t.expiresAt} <= ${t.createdAt} + interval '5 minutes'`),
})).enableRLS()

export const mcpConnections = pgTable('mcp_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull().references(() => mcpClients.id, { onDelete: 'cascade' }),
  resource: text('resource').notNull(),
  scope: text('scope').notNull().default('crrt:read'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull().default(sql`now() + interval '30 days'`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  user: index('mcp_connections_user').on(t.userId),
  scopeCheck: check('mcp_connections_scope', sql`${t.scope} in ('crrt:read','crrt:read crrt:implement','crrt:read crrt:review','crrt:read crrt:implement crrt:review','crrt:read crrt:implement crrt:review crrt:dashboard')`),
  lifetime: check('mcp_connections_lifetime', sql`${t.expiresAt} > ${t.createdAt} and ${t.expiresAt} <= ${t.createdAt} + interval '30 days'`),
})).enableRLS()

export const mcpCredentials = pgTable('mcp_credentials', {
  hash: text('hash').primaryKey(),
  connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  connection: index('mcp_credentials_connection').on(t.connectionId),
  hashCheck: check('mcp_credentials_hash', sql`${t.hash} ~ '^[0-9a-f]{64}$'`),
  kindCheck: check('mcp_credentials_kind', sql`${t.kind} in ('access', 'refresh')`),
  lifetime: check('mcp_credentials_lifetime', sql`${t.expiresAt} > ${t.createdAt} and ${t.expiresAt} <= ${t.createdAt} + case when ${t.kind} = 'access' then interval '15 minutes' else interval '30 days' end`),
})).enableRLS()

export const mcpLimits = pgTable('mcp_limits', {
  key: text('key').primaryKey(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  attempts: integer('attempts').notNull(),
}).enableRLS()

export const mcpWorkflows = pgTable('mcp_workflows', {
  shareId: uuid('share_id').primaryKey().references(() => feedbackShares.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
  requestKey: text('request_key').notNull(),
  requestHash: text('request_hash').notNull(),
  promptVersion: text('prompt_version').notNull().default('1'),
}, t => ({ request: uniqueIndex('mcp_workflow_request').on(t.connectionId,t.requestKey),
  shape: check('mcp_workflow_shape', sql`${t.requestKey} ~ '^[A-Za-z0-9_-]{16,128}$' and ${t.requestHash} ~ '^[0-9a-f]{64}$' and ${t.promptVersion}='1'`),
})).enableRLS()

// Service-only transactional operations, sourced here alongside the schema.
export const mcpSql = `
CREATE INDEX mcp_feedback_page ON public.comments(project_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE FUNCTION public.mcp_exchange(p_hash text,p_client uuid,p_redirect text,p_challenge text,p_resource text,p_access text,p_refresh text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE code public.mcp_codes; connection uuid;
BEGIN
  SELECT c.* INTO code FROM public.mcp_codes c JOIN public.mcp_clients cl ON cl.id=c.client_id
    JOIN auth.users u ON u.id=c.user_id
    WHERE c.hash=p_hash AND c.client_id=p_client AND c.redirect_uri=p_redirect AND c.challenge=p_challenge
    AND c.resource=p_resource AND c.expires_at>clock_timestamp() AND c.consumed_at IS NULL
    AND cl.revoked_at IS NULL AND c.redirect_uri=ANY(cl.redirect_uris)
    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<now())
    FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.mcp_codes SET consumed_at=clock_timestamp() WHERE hash=p_hash;
  INSERT INTO public.mcp_connections(user_id,client_id,resource,scope) VALUES(code.user_id,p_client,p_resource,code.scope) RETURNING id INTO connection;
  INSERT INTO public.mcp_credentials(hash,connection_id,kind,expires_at) VALUES
    (p_access,connection,'access',now()+interval '15 minutes'),(p_refresh,connection,'refresh',now()+interval '30 days');
  RETURN connection;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_refresh(p_hash text,p_client uuid,p_resource text,p_access text,p_refresh text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE token public.mcp_credentials; connection public.mcp_connections;
BEGIN
  SELECT c.* INTO connection FROM public.mcp_connections c JOIN public.mcp_credentials t ON t.connection_id=c.id
    JOIN public.mcp_clients cl ON cl.id=c.client_id JOIN auth.users u ON u.id=c.user_id
    WHERE t.hash=p_hash AND t.kind='refresh' AND c.client_id=p_client AND c.resource=p_resource
    AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp() AND cl.revoked_at IS NULL
    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<now()) FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO token FROM public.mcp_credentials WHERE hash=p_hash;
  IF token.consumed_at IS NOT NULL THEN
    UPDATE public.mcp_connections SET revoked_at=clock_timestamp() WHERE id=connection.id;
    RETURN NULL;
  END IF;
  IF token.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  UPDATE public.mcp_credentials SET consumed_at=clock_timestamp() WHERE hash=p_hash;
  INSERT INTO public.mcp_credentials(hash,connection_id,kind,expires_at) VALUES
    (p_access,connection.id,'access',least(now()+interval '15 minutes',connection.expires_at)),
    (p_refresh,connection.id,'refresh',connection.expires_at);
  RETURN connection.id;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_identity(p_hash text,p_resource text)
RETURNS TABLE(user_id uuid,email text,connection_id uuid,scope text) LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT c.user_id,u.email::text,c.id,c.scope FROM public.mcp_credentials t
  JOIN public.mcp_connections c ON c.id=t.connection_id JOIN public.mcp_clients cl ON cl.id=c.client_id
  JOIN auth.users u ON u.id=c.user_id WHERE t.hash=p_hash AND t.kind='access'
  AND t.expires_at>clock_timestamp() AND c.expires_at>clock_timestamp() AND c.revoked_at IS NULL
  AND cl.revoked_at IS NULL AND c.resource=p_resource
  AND u.deleted_at IS NULL AND u.email IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<now());
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_revoke(p_hash text,p_client uuid)
RETURNS void LANGUAGE sql SET search_path='' AS $$
  UPDATE public.mcp_connections SET revoked_at=clock_timestamp() WHERE client_id=p_client AND id IN
    (SELECT connection_id FROM public.mcp_credentials WHERE hash=p_hash);
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_reserve(p_key text,p_limit integer)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE reserved integer;
BEGIN
  INSERT INTO public.mcp_limits(key,window_start,attempts) VALUES(p_key,date_trunc('minute',clock_timestamp()),1)
  ON CONFLICT(key) DO UPDATE SET
    attempts=CASE WHEN mcp_limits.window_start<date_trunc('minute',clock_timestamp()) THEN 1 ELSE mcp_limits.attempts+1 END,
    window_start=date_trunc('minute',clock_timestamp()) RETURNING attempts INTO reserved;
  RETURN reserved<=p_limit;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_cleanup() RETURNS void LANGUAGE sql SET search_path='' AS $$
  DELETE FROM public.mcp_codes WHERE expires_at<now()-interval '1 day';
  DELETE FROM public.mcp_connections WHERE expires_at<now()-interval '1 day';
  DELETE FROM public.mcp_credentials WHERE kind='access' AND expires_at<now()-interval '1 day';
  DELETE FROM public.mcp_limits WHERE window_start<now()-interval '1 day';
$$;
--> statement-breakpoint
` + [
  'mcp_exchange(text,uuid,text,text,text,text,text)', 'mcp_refresh(text,uuid,text,text,text)',
  'mcp_identity(text,text)', 'mcp_revoke(text,uuid)', 'mcp_reserve(text,integer)', 'mcp_cleanup()',
].map(signature => `REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC,anon,authenticated;\nGRANT EXECUTE ON FUNCTION public.${signature} TO service_role;`).join('\n--> statement-breakpoint\n') + `
--> statement-breakpoint
GRANT ALL ON public.mcp_clients,public.mcp_codes,public.mcp_connections,public.mcp_credentials,public.mcp_limits,public.mcp_workflows TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`

export const mcpWorkflowSql = `
CREATE OR REPLACE FUNCTION public.create_actor_share(p_project text, p_actor uuid, p_share jsonb, p_comments uuid[])
RETURNS SETOF public.feedback_shares LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_share public.feedback_shares%ROWTYPE;
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  IF p_share ? 'mcp_connection' THEN PERFORM public.mcp_require_connection((p_share->>'mcp_connection')::uuid,p_actor,'crrt:implement'); END IF;
  IF p_share->>'scope_type' NOT IN ('page','selection') OR (p_share->>'scope_type'='page' AND nullif(p_share->>'scope_page_url','') IS NULL) THEN RAISE EXCEPTION 'invalid_share_scope'; END IF;
  SELECT array_agg(eligible.id) INTO v_ids FROM (
    SELECT c.id FROM public.comments c WHERE c.id=ANY(p_comments) AND c.project_id=p_project AND (c.visibility='shared' OR p_share ? 'mcp_connection') AND c.status='approved'
      AND (p_share->>'scope_type' <> 'page' OR c.url=p_share->>'scope_page_url') ORDER BY c.id FOR SHARE
  ) eligible;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids) <> cardinality(p_comments) THEN RAISE EXCEPTION 'share_comments_changed'; END IF;
  INSERT INTO public.feedback_shares(project_id,scope_type,scope_page_url,slug,access_token_hash,access_token_ciphertext,created_by,expires_at)
    VALUES(p_project,p_share->>'scope_type',p_share->>'scope_page_url',p_share->>'slug',p_share->>'access_token_hash',p_share->>'access_token_ciphertext','reviewer',(p_share->>'expires_at')::timestamptz)
    RETURNING * INTO v_share;
  INSERT INTO public.feedback_share_items(share_id,comment_id) SELECT v_share.id,unnest(v_ids);
  INSERT INTO public.feedback_events(share_id,actor_type,actor_id,event_type,payload)
    VALUES(v_share.id,'reviewer',p_actor::text,'share.created',jsonb_build_object('scopeType',v_share.scope_type,'commentCount',cardinality(v_ids)));
  RETURN NEXT v_share;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.guard_share_comment_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_share public.feedback_shares%ROWTYPE; v_project text; v_private boolean;
BEGIN
  IF NEW.comment_id IS NULL THEN RETURN NEW; END IF;
  SELECT s.project_id INTO v_project FROM public.feedback_shares s WHERE s.id=NEW.share_id;
  SELECT p.widget_private INTO v_private FROM public.projects p WHERE p.public_key=v_project FOR SHARE;
  SELECT s.* INTO v_share FROM public.feedback_shares s WHERE s.id=NEW.share_id FOR SHARE;
  IF NOT FOUND OR v_share.revoked_at IS NOT NULL OR v_share.expires_at<=clock_timestamp()
    OR (v_share.created_by='system' AND v_private) THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.comments c WHERE c.id=NEW.comment_id AND c.project_id=v_project AND (c.visibility='shared' OR EXISTS (SELECT 1 FROM public.mcp_workflows w JOIN public.mcp_connections mc ON mc.id=w.connection_id WHERE w.share_id=NEW.share_id AND mc.revoked_at IS NULL AND mc.expires_at>clock_timestamp())) AND (c.status='approved' OR (NEW.actor_type='reviewer' AND NEW.event_type IN ('comment.reviewed','comment.implementation_changed')))
    AND (v_share.scope_type <> 'page' OR c.url=v_share.scope_page_url) FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_share.scope_type <> 'project' THEN
    PERFORM 1 FROM public.feedback_share_items i WHERE i.share_id=NEW.share_id AND i.comment_id=NEW.comment_id FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_require_connection(p_connection uuid,p_actor uuid,p_scope text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.mcp_connections c JOIN public.mcp_clients cl ON cl.id=c.client_id JOIN auth.users u ON u.id=c.user_id
    WHERE c.id=p_connection AND c.user_id=p_actor AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
    AND cl.revoked_at IS NULL AND p_scope=ANY(string_to_array(c.scope,' '))
    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<now()) FOR SHARE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'insufficient_scope'; END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_prepare_work(p_connection uuid,p_actor uuid,p_project text,p_ids uuid[],p_key text,p_request_hash text,p_share jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path='' AS $$
DECLARE work public.mcp_workflows; item public.feedback_shares; eligible uuid[];
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'agent:operate');
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:implement');
  PERFORM public.cloud_validate_write(public.cloud_owner(p_project));
  IF cardinality(p_ids) IS NULL OR cardinality(p_ids)<1 OR cardinality(p_ids)>20 OR p_key !~ '^[A-Za-z0-9_-]{16,128}$'
    OR p_request_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_work_request'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-mcp-work:'||p_connection::text||':'||p_key,0));
  SELECT * INTO work FROM public.mcp_workflows WHERE connection_id=p_connection AND request_key=p_key;
  IF FOUND THEN
    IF work.request_hash IS DISTINCT FROM p_request_hash THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    SELECT * INTO item FROM public.feedback_shares WHERE id=work.share_id AND revoked_at IS NULL AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RAISE EXCEPTION 'work_unavailable'; END IF;
    RETURN work.share_id;
  END IF;
  SELECT array_agg(c.id ORDER BY c.id) INTO eligible FROM (
    SELECT id FROM public.comments WHERE project_id=p_project AND id=ANY(p_ids) AND status='approved'
      AND coalesce(implementation_status,'unassigned') NOT IN ('ready_for_testing','done') ORDER BY id FOR UPDATE
  ) c;
  IF cardinality(eligible) IS DISTINCT FROM cardinality(p_ids) THEN RAISE EXCEPTION 'feedback_not_eligible'; END IF;
  SELECT * INTO item FROM public.create_actor_share(p_project,p_actor,p_share||jsonb_build_object('mcp_connection',p_connection),p_ids);
  INSERT INTO public.mcp_workflows(share_id,connection_id,request_key,request_hash) VALUES(item.id,p_connection,p_key,p_request_hash);
  RETURN item.id;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_work_operation(p_connection uuid,p_actor uuid,p_work uuid,p_agent text,p_comment uuid,p_op text,p_key text,p_summary text,p_request_hash text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE item public.feedback_shares; feedback public.comments; agent text; target text; event text; result record; old_hash text;
BEGIN
  SELECT s.* INTO item FROM public.mcp_workflows w JOIN public.feedback_shares s ON s.id=w.share_id
    WHERE w.share_id=p_work AND w.connection_id=p_connection;
  IF NOT FOUND THEN RAISE EXCEPTION 'work_unavailable'; END IF;
  PERFORM public.lock_feedback_actor(item.project_id,p_actor,'agent:operate');
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:implement');
  PERFORM public.cloud_validate_write(public.cloud_owner(item.project_id));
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
  PERFORM public.write_agent_presence(item.id,item.access_token_hash,agent,CASE p_op WHEN 'block' THEN 'blocked' WHEN 'complete' THEN 'idle' WHEN 'claim' THEN 'idle' ELSE 'working' END,p_summary);
  RETURN jsonb_build_object('outcome',result.outcome,'projectId',item.project_id,'feedbackId',p_comment,'implementationStatus',coalesce(result.comment_row->>'implementation_status',feedback.implementation_status));
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_set_feedback_status(p_connection uuid,p_actor uuid,p_project text,p_comment uuid,p_expected text,p_review text,p_implementation text,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE feedback public.comments; patch jsonb:='{}'; share_id uuid; review_status text;
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:manage');
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:review');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:'||p_project,0));
  SELECT * INTO feedback FROM public.comments WHERE id=p_comment AND project_id=p_project FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'feedback_not_found'; END IF;
  IF feedback.updated_at IS DISTINCT FROM p_expected::timestamptz THEN RAISE EXCEPTION 'status_conflict'; END IF;
  IF p_reason IS NULL OR btrim(p_reason)='' OR length(p_reason)>1000 OR (p_review IS NULL AND p_implementation IS NULL) THEN RAISE EXCEPTION 'invalid_status_request'; END IF;
  IF p_review IS NOT NULL THEN
    IF p_review NOT IN ('pending','approved','rejected') THEN RAISE EXCEPTION 'invalid_review_status'; END IF;
    patch:=patch||jsonb_build_object('status',p_review);
    IF p_review<>'approved' THEN patch:=patch||jsonb_build_object('implementation_status','unassigned','claimed_by_agent_id',NULL); END IF;
  END IF;
  IF p_implementation IS NOT NULL THEN
    IF p_implementation NOT IN ('unassigned','ready_for_testing','done') THEN RAISE EXCEPTION 'invalid_implementation_status'; END IF;
    patch:=patch||jsonb_build_object('implementation_status',p_implementation,'claimed_by_agent_id',NULL);
  END IF;
  SELECT * INTO feedback FROM public.mutate_actor_feedback(p_project,p_actor,p_comment,patch);
  -- Activity is part of the status transaction. A publication error rolls back
  -- the mutation too, preserving expectedUpdatedAt for a safe identical retry.
  review_status:=CASE feedback.status WHEN 'approved' THEN 'accepted' WHEN 'rejected' THEN 'rejected' ELSE 'open' END;
  FOR share_id IN
    SELECT s.id FROM public.feedback_shares s JOIN public.feedback_share_items i ON i.share_id=s.id
    WHERE i.comment_id=p_comment AND s.project_id=p_project AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
    ORDER BY s.id FOR SHARE OF s
  LOOP
    -- Reuse the existing event store and its current selection/privacy guard.
    INSERT INTO public.feedback_events(share_id,comment_id,actor_type,actor_id,event_type,payload) VALUES
      (share_id,p_comment,'reviewer',p_actor::text,'comment.reviewed',jsonb_build_object('reviewStatus',review_status,'reason',p_reason)),
      (share_id,p_comment,'reviewer',p_actor::text,'comment.implementation_changed',jsonb_build_object('implementationStatus',feedback.implementation_status,'reason',p_reason));
  END LOOP;
  RETURN jsonb_build_object('projectId',p_project,'feedbackId',p_comment,'reviewStatus',review_status,'implementationStatus',feedback.implementation_status,'updatedAt',feedback.updated_at);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mcp_require_connection(uuid,uuid,text), public.mcp_prepare_work(uuid,uuid,text,uuid[],text,text,jsonb), public.mcp_work_operation(uuid,uuid,uuid,text,uuid,text,text,text,text), public.mcp_set_feedback_status(uuid,uuid,text,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.mcp_require_connection(uuid,uuid,text), public.mcp_prepare_work(uuid,uuid,text,uuid[],text,text,jsonb), public.mcp_work_operation(uuid,uuid,uuid,text,uuid,text,text,text,text), public.mcp_set_feedback_status(uuid,uuid,text,uuid,text,text,text,text) TO service_role;

`;

// Optional version check is evaluated while holding the same row lock as the
// write. Legacy callers omit it; Undo callers must send the version they changed.
export const feedbackVersionGuardSql = projectPrivacyActorSql
  .slice(projectPrivacyActorSql.indexOf('CREATE FUNCTION public.mutate_actor_feedback('), projectPrivacyActorSql.indexOf('CREATE FUNCTION public.accept_actor_comment_if_open('))
  .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
  .replace('IF NOT FOUND THEN RETURN; END IF;', `IF NOT FOUND THEN RETURN; END IF;
  IF p_patch ? 'expected_updated_at' AND NOT EXISTS (
    SELECT 1 FROM public.comments c WHERE c.id=p_comment AND c.project_id=p_project
      AND c.updated_at = (p_patch->>'expected_updated_at')::timestamptz
  ) THEN RAISE EXCEPTION 'status_conflict'; END IF;`)

// Additive Inbox APIs: legacy assignment keeps its return shape. The new variant
// returns the exact committed version required for a safe inverse.
export const inboxRestoreSql = inboxBulkAssignmentSql
  .slice(0, inboxBulkAssignmentSql.indexOf('--> statement-breakpoint'))
  .replace('assign_actor_inbox_feedback(', 'assign_actor_inbox_feedback_with_versions(')
  .replace('RETURNS TABLE(id uuid)', 'RETURNS TABLE(id uuid, updated_at timestamptz)')
  .replace('RETURNING c.id;', 'RETURNING c.id,c.updated_at;') + `
--> statement-breakpoint
CREATE FUNCTION public.restore_actor_inbox_feedback(p_actor uuid,p_project text,p_items jsonb)
RETURNS TABLE(id uuid) LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:manage');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project,0));
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'invalid_selection'; END IF;
  -- Lock rows before checking references: share creation takes FOR SHARE and
  -- must finish first (or wait until the project assignment has been removed).
  PERFORM 1 FROM public.comments c JOIN jsonb_to_recordset(p_items) AS x(id uuid,updated_at timestamptz) ON x.id=c.id
    WHERE c.project_id=p_project ORDER BY c.id FOR UPDATE OF c;
  RETURN QUERY UPDATE public.comments c SET project_id=NULL,visibility='shared',updated_at=now()
    FROM jsonb_to_recordset(p_items) AS x(id uuid,updated_at timestamptz)
    WHERE c.id=x.id AND c.project_id=p_project AND c.source='extension' AND c.created_by_user_id=p_actor
      AND c.updated_at=x.updated_at
      AND NOT EXISTS(SELECT 1 FROM public.feedback_share_items i WHERE i.comment_id=c.id)
      AND NOT EXISTS(SELECT 1 FROM public.comment_external_work w WHERE w.comment_id=c.id)
    RETURNING c.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.assign_actor_inbox_feedback_with_versions(uuid,text,uuid[],text), public.restore_actor_inbox_feedback(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.assign_actor_inbox_feedback_with_versions(uuid,text,uuid[],text), public.restore_actor_inbox_feedback(uuid,text,jsonb) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// Forward repair for 0048: keep Cloud quota admission ahead of comment locks,
// and allow personal extension feedback without charging a NULL project owner.
export const inboxRestoreCloudSql = [
  cloudInboxAssignmentSql.slice(0, cloudInboxAssignmentSql.indexOf('--> statement-breakpoint'))
    .replace('assign_actor_inbox_feedback(', 'assign_actor_inbox_feedback_with_versions(')
    .replace('RETURNS TABLE(id uuid)', 'RETURNS TABLE(id uuid, updated_at timestamptz)')
    .replace('RETURNING c.id;', 'RETURNING c.id,c.updated_at;'),
  inboxRestoreSql.slice(inboxRestoreSql.indexOf('CREATE FUNCTION public.restore_actor_inbox_feedback('), inboxRestoreSql.indexOf('--> statement-breakpoint\nREVOKE ALL'))
    .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replace("  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:manage');", `  PERFORM public.lock_feedback_actor(p_project,p_actor,'feedback:manage');
  PERFORM public.cloud_require_write(public.cloud_owner(p_project));`),
  cloudPlansSql.match(/CREATE FUNCTION public\.cloud_comment_guard\(\)[\s\S]*?\n\$\$;/)![0]
    .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replace('  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;', `  IF NOT public.cloud_enabled() THEN RETURN NEW; END IF;
  IF NEW.source='extension' AND NEW.project_id IS NULL THEN
    -- Returning to Inbox remains a write against the previous project owner;
    -- new personal Inbox items do not consume a project's Cloud quota.
    IF TG_OP='UPDATE' AND OLD.project_id IS NOT NULL THEN
      PERFORM public.cloud_validate_write(public.cloud_owner(OLD.project_id));
    END IF;
    RETURN NEW;
  END IF;`),
  "NOTIFY pgrst, 'reload schema';",
].join('\n--> statement-breakpoint\n')

// In-place dashboard permission upgrades. A request is not a credential: the
// owning dashboard account must approve it, and the live connection is rechecked.
export const mcpPermissionUpgrades = pgTable('mcp_permission_upgrades', {
  id: uuid('id').primaryKey().defaultRandom(),
  connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
  bundle: text('bundle').notNull().default('dashboard-v1'),
  state: text('state').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull().default(sql`now() + interval '10 minutes'`),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, t => ({
  connection: index('mcp_permission_upgrades_connection').on(t.connectionId),
  bundleCheck: check('mcp_permission_upgrades_bundle', sql`${t.bundle} = 'dashboard-v1'`),
  stateCheck: check('mcp_permission_upgrades_state', sql`${t.state} in ('pending','approved','declined')`),
  lifetime: check('mcp_permission_upgrades_lifetime', sql`${t.expiresAt} > ${t.createdAt} and ${t.expiresAt} <= ${t.createdAt} + interval '10 minutes'`),
})).enableRLS()

export const mcpDashboardUpgradeSql = `
CREATE FUNCTION public.mcp_request_dashboard_upgrade(p_connection uuid,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE request public.mcp_permission_upgrades;
BEGIN
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:read');
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-mcp-upgrade:'||p_connection::text,0));
  SELECT * INTO request FROM public.mcp_permission_upgrades WHERE connection_id=p_connection
    AND state='pending' AND expires_at>clock_timestamp() ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO public.mcp_permission_upgrades(connection_id) VALUES(p_connection) RETURNING * INTO request;
  END IF;
  RETURN to_jsonb(request);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.mcp_decide_dashboard_upgrade(p_request uuid,p_actor uuid,p_decision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE request public.mcp_permission_upgrades; connection public.mcp_connections; client_name text;
BEGIN
  IF p_decision NOT IN ('inspect','approve','deny') THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  -- Lock the connection first, matching revocation and credential refresh.
  SELECT c.* INTO connection FROM public.mcp_connections c JOIN public.mcp_permission_upgrades r ON r.connection_id=c.id
    WHERE r.id=p_request AND c.user_id=p_actor FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'upgrade_unavailable'; END IF;
  PERFORM public.mcp_require_connection(connection.id,p_actor,'crrt:read');
  SELECT * INTO request FROM public.mcp_permission_upgrades WHERE id=p_request FOR UPDATE;
  SELECT name INTO client_name FROM public.mcp_clients WHERE id=connection.client_id;
  IF request.state='pending' AND request.expires_at<=clock_timestamp() THEN
    RETURN jsonb_build_object('state','expired','name',client_name,'bundle',request.bundle);
  END IF;
  IF request.state='pending' AND p_decision<>'inspect' THEN
    IF p_decision='approve' THEN
      UPDATE public.mcp_connections SET scope='crrt:read crrt:implement crrt:review crrt:dashboard' WHERE id=connection.id;
    END IF;
    UPDATE public.mcp_permission_upgrades SET state=CASE WHEN p_decision='approve' THEN 'approved' ELSE 'declined' END,
      decided_at=clock_timestamp() WHERE id=request.id RETURNING * INTO request;
  END IF;
  RETURN jsonb_build_object('state',request.state,'name',client_name,'bundle',request.bundle,'expiresAt',request.expires_at);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mcp_request_dashboard_upgrade(uuid,uuid),public.mcp_decide_dashboard_upgrade(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.mcp_request_dashboard_upgrade(uuid,uuid),public.mcp_decide_dashboard_upgrade(uuid,uuid,text) TO service_role;
--> statement-breakpoint
GRANT ALL ON public.mcp_permission_upgrades TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
`;

// Durable retry receipts. A reserved operation without a receipt is deliberately
// not replayed: a process may have stopped after an external side effect.
export const mcpDashboardOperations = pgTable('mcp_dashboard_operations', {
  connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
  requestKey: text('request_key').notNull(),
  requestHash: text('request_hash').notNull(),
  response: jsonb('response'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({
  pk: primaryKey({ columns: [t.connectionId, t.requestKey] }),
  shape: check('mcp_dashboard_operations_shape', sql`${t.requestKey} ~ '^[A-Za-z0-9_-]{16,128}$' and ${t.requestHash} ~ '^[0-9a-f]{64}$'`),
})).enableRLS()

export const mcpDashboardReceiptsSql = `
GRANT ALL ON public.mcp_dashboard_operations TO service_role;
`;

export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: text('project_id').references(() => projects.publicKey, { onDelete: 'set null' }),
  accessMode: text('access_mode').notNull().default('private'),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  version: integer('version').notNull().default(1),
  publishedRevision: integer('published_revision'),
  shareKey: uuid('share_key').notNull().defaultRandom().unique(),
  sharing: boolean('sharing').notNull().default(false),
  passwordHash: text('password_hash'),
  accessVersion: integer('access_version').notNull().default(1),
  archived: boolean('archived').notNull().default(false),
  createdBy: uuid('created_by').notNull().references(() => authUsers.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({ project: index('documents_project_updated').on(t.projectId, t.updatedAt),
  access: check('documents_access', sql`${t.accessMode} in ('private','project','link','password') AND (${t.accessMode}<>'project' OR ${t.projectId} IS NOT NULL) AND (${t.accessMode}<>'password' OR ${t.passwordHash} IS NOT NULL)`),
  size: check('documents_size', sql`length(${t.title}) between 1 and 200 AND octet_length(${t.body}) <= 262144`),
  version: check('documents_version', sql`${t.version} > 0 AND ${t.accessVersion} > 0`),
})).enableRLS()

export const documentUnlockRequests = pgTable('document_unlock_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
  shareKey: uuid('share_key').notNull(),
  browserProofHash: text('browser_proof_hash').notNull(),
  pollProofHash: text('poll_proof_hash').notNull(),
  accessToken: text('access_token'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => ({ connection: index('document_unlock_requests_connection').on(t.connectionId) })).enableRLS()

export const documentRevisions = pgTable('document_revisions', {
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  summary: text('summary').notNull(),
  actorId: uuid('actor_id').notNull().references(() => authUsers.id),
  agentId: text('agent_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({ pk: primaryKey({ columns: [t.documentId, t.number] }),
  number: check('document_revisions_number', sql`${t.number} > 0`),
})).enableRLS()

export const documentFeedback = pgTable('document_feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  parentId: uuid('parent_id'),
  quote: text('quote').notNull().default(''),
  prefix: text('prefix').notNull().default(''),
  suffix: text('suffix').notNull().default(''),
  target: jsonb('target'),
  body: text('body').notNull(),
  author: text('author').notNull(),
  actorId: uuid('actor_id').references(() => authUsers.id),
  reviewStatus: text('review_status').notNull().default('open'),
  implementationStatus: text('implementation_status').notNull().default('unassigned'),
  claimedBy: text('claimed_by'),
  progressUpdates: jsonb('progress_updates').notNull().default(sql`'[]'::jsonb`),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => ({ document: index('document_feedback_document').on(t.documentId, t.createdAt),
  identity: uniqueIndex('document_feedback_identity').on(t.id, t.documentId, t.revision),
  revisionFk: foreignKey({ columns: [t.documentId,t.revision], foreignColumns: [documentRevisions.documentId,documentRevisions.number] }).onDelete('cascade'),
  parentFk: foreignKey({ columns: [t.parentId,t.documentId,t.revision], foreignColumns: [t.id,t.documentId,t.revision] }).onDelete('cascade'),
  review: check('document_feedback_review', sql`${t.reviewStatus} in ('open','accepted','rejected')`),
  progress: check('document_feedback_progress', sql`${t.implementationStatus} in ('unassigned','in_progress','blocked','ready_for_testing','done')`),
  size: check('document_feedback_size', sql`length(${t.body}) between 1 and 8000 AND length(${t.quote}) <= 2000 AND length(${t.author}) between 1 and 100`),
})).enableRLS()

export const documentOperations = pgTable('document_operations', {
  key: text('key').primaryKey(),
  documentId: uuid('document_id').notNull(),
  projectId: text('project_id').references(() => projects.publicKey, { onDelete: 'set null' }),
  ownerId: uuid('owner_id').notNull(),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  requestHash: text('request_hash').notNull(),
  result: jsonb('result').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}).enableRLS()

export const documentInvites = pgTable('document_invites', {
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.documentId,t.email] }), email: check('document_invites_email', sql`length(${t.email}) between 3 and 254 AND ${t.email}=lower(${t.email})`) })).enableRLS()

// Kept in the schema source alongside Drizzle's tables. Append this export to
// this stack's one generated migration, never to an existing trunk migration.
export const documentsSql = `
GRANT ALL ON public.documents,public.document_revisions,public.document_feedback,public.document_operations,public.document_invites,public.document_unlock_requests TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.document_project_removed() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.project_id IS NULL AND NEW.access_mode='project' THEN
    NEW.access_mode:='private'; NEW.sharing:=false; NEW.access_version:=OLD.access_version+1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER document_project_removed BEFORE UPDATE OF project_id ON public.documents FOR EACH ROW EXECUTE FUNCTION public.document_project_removed();
--> statement-breakpoint
CREATE FUNCTION public.document_command(p_actor uuid,p_id uuid,p_action text,p_input jsonb,p_key text,p_hash text,p_access integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.documents; f public.document_feedback; r public.document_revisions;
  m public.project_members; old public.document_operations; result jsonb; v_key text; n integer; v_role text; v_mode text; v_project text;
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
  IF p_actor IS NOT NULL AND p_actor=coalesce(d.created_by,old.owner_id) THEN v_role:='admin';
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
    PERFORM public.cloud_require_write(coalesce(public.cloud_owner(d.project_id),d.created_by));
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
REVOKE ALL ON FUNCTION public.document_command(uuid,uuid,text,jsonb,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.document_command(uuid,uuid,text,jsonb,text,text,integer) TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.document_revision_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' OR EXISTS(SELECT 1 FROM public.documents WHERE id=OLD.document_id) THEN RAISE EXCEPTION 'published_revision_immutable'; END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER document_revision_immutable BEFORE UPDATE OR DELETE ON public.document_revisions FOR EACH ROW EXECUTE FUNCTION public.document_revision_immutable();
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`;


export const appsumoSql = `
-- Serialize each user's redemptions so the per-user limit and the one-code rule
-- cannot race. The conditional UPDATE is the atomic claim: a concurrent caller
-- re-reads the committed row and finds it already redeemed.
CREATE FUNCTION public.redeem_appsumo_code(p_user uuid, p_code text, p_max_failures integer DEFAULT 10)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_code text; v_now timestamptz:=clock_timestamp();
BEGIN
  IF p_user IS NULL OR p_code IS NULL OR length(p_code) NOT BETWEEN 1 AND 128 THEN RETURN 'invalid_code'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-appsumo:' || p_user::text, 0));
  IF EXISTS(SELECT 1 FROM public.appsumo_codes WHERE redeemed_by_user_id=p_user) THEN RETURN 'already_has_plan'; END IF;
  IF (SELECT count(*) FROM public.appsumo_redemption_attempts
      WHERE user_id=p_user AND created_at>v_now-interval '1 hour')>=p_max_failures THEN
    RETURN 'rate_limited';
  END IF;
  UPDATE public.appsumo_codes SET redeemed_at=v_now, redeemed_by_user_id=p_user
    WHERE code=p_code AND redeemed_at IS NULL RETURNING code INTO v_code;
  IF v_code IS NULL THEN
    INSERT INTO public.appsumo_redemption_attempts(user_id) VALUES (p_user);
    IF EXISTS(SELECT 1 FROM public.appsumo_codes WHERE code=p_code) THEN RETURN 'already_redeemed'; END IF;
    RETURN 'invalid_code';
  END IF;
  INSERT INTO public.billing_accounts(user_id,is_legacy) VALUES (p_user,true)
    ON CONFLICT (user_id) DO UPDATE SET is_legacy=true, updated_at=now();
  RETURN 'redeemed';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.redeem_appsumo_code(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_appsumo_code(uuid,text,integer) TO service_role;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.cloud_entitlements(p_owner uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.billing_accounts%ROWTYPE; v_projects integer; v_users integer; v_writes boolean:=false;
BEGIN
  SELECT * INTO b FROM public.cloud_effective_account(p_owner);
  SELECT count(*) INTO v_projects FROM public.project_members WHERE user_id=p_owner AND is_owner;
  SELECT count(*) INTO v_users FROM public.cloud_internal_identities(p_owner);
  BEGIN PERFORM public.cloud_validate_write(p_owner); v_writes:=true;
    EXCEPTION WHEN raise_exception THEN v_writes:=false; END;
  RETURN jsonb_build_object('mode',CASE WHEN public.cloud_enabled() THEN 'cloud' ELSE 'community' END,
    'isLegacy',coalesce(b.is_legacy,false),'plan',b.plan,'status',coalesce(b.subscription_status,'none'),'canWrite',v_writes,'trialUsed',coalesce(b.trial_used,false),
    'appsumo',EXISTS(SELECT 1 FROM public.appsumo_codes WHERE redeemed_by_user_id=p_owner),
    'resetAt',(SELECT w.window_end FROM public.cloud_usage_window(b.period_start,b.period_end) w),'usage',jsonb_build_object('projects',v_projects,'internal_users',v_users,
    'comments',public.cloud_usage_count(p_owner,'comments'),'product_audits',public.cloud_usage_count(p_owner,'product_audits')),
    'limits',jsonb_build_object('projects',public.cloud_limit(p_owner,'projects'),
    'internal_users',public.cloud_limit(p_owner,'internal_users'),'comments',public.cloud_limit(p_owner,'comments'),
    'product_audits',public.cloud_limit(p_owner,'product_audits')));
END;
$$;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`;

// Migration 0054: included_pro replaces is_legacy as the grant. Re-create every
// function that granted Pro from is_legacy so it reads included_pro.
function includedProFunction(source: string, name: string, from: string, to: string) {
  const fn = source.match(new RegExp('CREATE (?:OR REPLACE )?FUNCTION public\\.' + name + '\\([\\s\\S]*?\\$\\$;'))![0]
  return fn.replace(/CREATE (OR REPLACE )?FUNCTION/, 'CREATE OR REPLACE FUNCTION').replace(from, to)
}

export const includedProSql = [
  includedProFunction(legacyBillingSql, 'cloud_effective_account', 'IF b.is_legacy AND', 'IF b.included_pro IS NOT NULL AND'),
  // Any row without Stripe history, including one an AppSumo refund leaves, must
  // not block deleting the user. The early-user cleanup function can be owned by
  // another role, so add a second trigger instead of replacing it.
  includedProFunction(legacyBillingSql, 'delete_unbilled_legacy_account', ' AND is_legacy\n', '\n')
    .replaceAll('delete_unbilled_legacy_account', 'delete_unbilled_account'),
  `CREATE TRIGGER delete_unbilled_account BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.delete_unbilled_account();`,
  `REVOKE ALL ON FUNCTION public.delete_unbilled_account() FROM PUBLIC,anon,authenticated;`,
  includedProFunction(legacyBillingSql, 'create_approved_widget_agent_share', 'NOT coalesce(v_billing.is_legacy,false)', 'v_billing.included_pro IS NULL'),
  includedProFunction(recordSql, 'record_charge_payload', 'coalesce(billing.is_legacy,false)', 'billing.included_pro IS NOT NULL'),
  `DROP FUNCTION public.redeem_appsumo_code(uuid,text,integer);
--> statement-breakpoint
-- Serialize each user's redemptions so the per-user limit and the one-code rule
-- cannot race. The conditional UPDATE is the atomic claim: a concurrent caller
-- re-reads the committed row and finds it already redeemed.
CREATE FUNCTION public.redeem_appsumo_code(p_user uuid, p_code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_code text; v_now timestamptz:=clock_timestamp();
BEGIN
  IF p_user IS NULL OR p_code IS NULL OR length(p_code) NOT BETWEEN 1 AND 128 THEN RETURN 'invalid_code'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-appsumo:' || p_user::text, 0));
  IF EXISTS(SELECT 1 FROM public.appsumo_codes WHERE redeemed_by_user_id=p_user) THEN RETURN 'already_has_plan'; END IF;
  IF (SELECT count(*) FROM public.appsumo_redemption_attempts
      WHERE user_id=p_user AND created_at>v_now-interval '1 hour')>=10 THEN
    RETURN 'rate_limited';
  END IF;
  UPDATE public.appsumo_codes SET redeemed_at=v_now, redeemed_by_user_id=p_user
    WHERE code=p_code AND redeemed_at IS NULL RETURNING code INTO v_code;
  IF v_code IS NULL THEN
    INSERT INTO public.appsumo_redemption_attempts(user_id) VALUES (p_user);
    IF EXISTS(SELECT 1 FROM public.appsumo_codes WHERE code=p_code) THEN RETURN 'already_redeemed'; END IF;
    RETURN 'invalid_code';
  END IF;
  -- Lifetime outranks early access; is_legacy still records the early user.
  INSERT INTO public.billing_accounts(user_id,included_pro) VALUES (p_user,'appsumo')
    ON CONFLICT (user_id) DO UPDATE SET included_pro='appsumo', updated_at=now();
  RETURN 'redeemed';
END;
$$;
--> statement-breakpoint
-- Refunds: the code stays used (redeemed_at is kept) but no longer belongs to
-- anyone, and the account falls back to early access or to no included plan.
-- shortcut: assumes early access is still running; update this when it ends.
CREATE FUNCTION public.revoke_appsumo_code(p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid;
BEGIN
  SELECT redeemed_by_user_id INTO v_user FROM public.appsumo_codes
    WHERE code=p_code AND redeemed_by_user_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.appsumo_codes SET redeemed_by_user_id=NULL WHERE code=p_code;
  UPDATE public.billing_accounts SET included_pro=CASE WHEN is_legacy THEN 'early_access' END, updated_at=now()
    WHERE user_id=v_user AND included_pro='appsumo';
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.redeem_appsumo_code(uuid,text), public.revoke_appsumo_code(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_appsumo_code(uuid,text), public.revoke_appsumo_code(text) TO service_role;`,
  `CREATE OR REPLACE FUNCTION public.cloud_entitlements(p_owner uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.billing_accounts%ROWTYPE; v_projects integer; v_users integer; v_writes boolean:=false;
BEGIN
  SELECT * INTO b FROM public.cloud_effective_account(p_owner);
  SELECT count(*) INTO v_projects FROM public.project_members WHERE user_id=p_owner AND is_owner;
  SELECT count(*) INTO v_users FROM public.cloud_internal_identities(p_owner);
  BEGIN PERFORM public.cloud_validate_write(p_owner); v_writes:=true;
    EXCEPTION WHEN raise_exception THEN v_writes:=false; END;
  RETURN jsonb_build_object('mode',CASE WHEN public.cloud_enabled() THEN 'cloud' ELSE 'community' END,
    'isLegacy',coalesce(b.is_legacy,false),'includedPro',b.included_pro,'plan',b.plan,'status',coalesce(b.subscription_status,'none'),'canWrite',v_writes,'trialUsed',coalesce(b.trial_used,false),
    'resetAt',(SELECT w.window_end FROM public.cloud_usage_window(b.period_start,b.period_end) w),'usage',jsonb_build_object('projects',v_projects,'internal_users',v_users,
    'comments',public.cloud_usage_count(p_owner,'comments'),'product_audits',public.cloud_usage_count(p_owner,'product_audits')),
    'limits',jsonb_build_object('projects',public.cloud_limit(p_owner,'projects'),
    'internal_users',public.cloud_limit(p_owner,'internal_users'),'comments',public.cloud_limit(p_owner,'comments'),
    'product_audits',public.cloud_limit(p_owner,'product_audits')));
END;
$$;`,
  `NOTIFY pgrst, 'reload schema';`,
].join('\n--> statement-breakpoint\n') + '\n'

// Migration 0055 (studio backend): per-project open count and live-agent flag
// for every project the actor belongs to. Projects whose feedback the actor may
// not read are left out, and guests count only shared feedback, exactly as in
// read_project_feedback. "Open" matches the dashboard's open display status.
export const studioProjectActivitySql = `
CREATE FUNCTION public.project_activity(p_actor uuid, p_live_since timestamptz)
RETURNS TABLE(project_key text, open_count integer, agent_live boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.project_key,
    (SELECT count(*)::integer FROM public.comments c WHERE c.project_id=m.project_key
      AND (m.role <> 'guest' OR c.visibility='shared')
      AND coalesce(c.status,'') NOT IN ('approved','accepted','rejected')
      AND coalesce(c.implementation_status,'') NOT IN ('done','ready_for_testing')),
    EXISTS (SELECT 1 FROM public.feedback_shares s JOIN public.agent_presence a ON a.share_id=s.id
      WHERE s.project_id=m.project_key AND s.revoked_at IS NULL AND s.expires_at > now() AND a.last_seen_at > p_live_since)
  FROM public.project_members m JOIN public.projects p ON p.public_key=m.project_key
  WHERE m.user_id=p_actor
    AND (NOT p.widget_private OR p.feedback_access='team' OR m.role='admin' OR m.is_owner);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.project_activity(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.project_activity(uuid, timestamptz) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// Migration 0055 (studio backend): brain rules that apply to projects whose
// feedback the actor may read (same rule as read_project_feedback): each such
// project's own rules plus its owner's workspace rules. p_project_key narrows
// to one project. The NOTIFY above reloads PostgREST at commit, after this too.
export const studioBrainRulesSql = `
CREATE FUNCTION public.brain_rules_for(p_actor uuid, p_project_key text)
RETURNS SETOF public.brain_rules
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.* FROM public.brain_rules r
  WHERE EXISTS (SELECT 1 FROM public.project_members m
    JOIN public.projects p ON p.public_key=m.project_key
    LEFT JOIN public.project_members o ON o.project_key=m.project_key AND o.is_owner
    WHERE m.user_id=p_actor AND (p_project_key IS NULL OR m.project_key=p_project_key)
      AND (NOT p.widget_private OR p.feedback_access='team' OR m.role='admin' OR m.is_owner)
      AND (r.project_key=m.project_key OR (r.project_key IS NULL AND r.owner_user_id=o.user_id AND m.role<>'guest')))
  ORDER BY r.project_key NULLS FIRST, r.created_at, r.id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.brain_rules_for(uuid, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.brain_rules_for(uuid, text) TO service_role;
`

// Migration 0055 (studio backend): group Ready for Agent comments (approved,
// shared, not yet in testing or done) into next steps by page URL (without
// query or hash) and element, then return the project's open and paused steps,
// oldest first (steps made by one sync by their earliest comment). Runs on every read; the advisory lock serializes concurrent
// syncs of one project, and the partial unique index keeps one step per group.
export const studioNextStepsSql = `
CREATE FUNCTION public.sync_next_steps(p_project text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-next-steps:'||p_project,0));
  -- Comments no longer ready and not completed (reopened, rejected) leave their step.
  DELETE FROM public.next_step_comments l USING public.next_steps s, public.comments c
    WHERE s.id=l.next_step_id AND c.id=l.comment_id AND s.project_key=p_project AND s.status<>'done'
      AND (c.status IS DISTINCT FROM 'approved' OR c.visibility<>'shared')
      AND coalesce(c.implementation_status,'unassigned') NOT IN ('ready_for_testing','done');
  WITH ready AS (
    SELECT c.id, c.created_at, c.comment,
      split_part(split_part(coalesce(c.url,''),'#',1),'?',1) AS page,
      split_part(split_part(coalesce(c.url,''),'#',1),'?',1)||'|'||coalesce(c.element,'') AS group_key
    FROM public.comments c
    WHERE c.project_id=p_project AND c.status='approved' AND c.visibility='shared'
      AND coalesce(c.implementation_status,'unassigned') NOT IN ('ready_for_testing','done')
      AND NOT EXISTS (SELECT 1 FROM public.next_step_comments l JOIN public.next_steps s ON s.id=l.next_step_id
        WHERE l.comment_id=c.id AND s.status<>'done')
  ), created AS (
    INSERT INTO public.next_steps(project_key,group_key,title,tag)
    SELECT DISTINCT ON (group_key) p_project, group_key, left(btrim(coalesce(comment,'')),120),
      coalesce(nullif(regexp_replace(page,'^[A-Za-z][A-Za-z0-9+.-]*://[^/]*',''),''),'/')
    FROM ready ORDER BY group_key, created_at, id
    ON CONFLICT (project_key,group_key) WHERE status <> 'done' DO NOTHING
    RETURNING id, group_key
  ), steps AS (
    SELECT id, group_key FROM created
    UNION ALL SELECT id, group_key FROM public.next_steps WHERE project_key=p_project AND status<>'done'
  )
  INSERT INTO public.next_step_comments(next_step_id,comment_id)
  SELECT s.id, r.id FROM ready r JOIN steps s ON s.group_key=r.group_key
  ON CONFLICT DO NOTHING;
  DELETE FROM public.next_steps s WHERE s.project_key=p_project AND s.status<>'done'
    AND NOT EXISTS (SELECT 1 FROM public.next_step_comments l WHERE l.next_step_id=s.id);
  UPDATE public.next_steps s SET status='done', completed_at=now(), updated_at=now()
    WHERE s.project_key=p_project AND s.status<>'done'
      AND NOT EXISTS (SELECT 1 FROM public.next_step_comments l JOIN public.comments c ON c.id=l.comment_id
        WHERE l.next_step_id=s.id AND coalesce(c.implementation_status,'unassigned') NOT IN ('ready_for_testing','done'));
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object(
    'id',s.id,'title',s.title,'tag',s.tag,'status',s.status,'createdAt',s.created_at,
    'comments',(SELECT jsonb_agg(jsonb_build_object('id',c.id,'body',coalesce(c.comment,''),'authorName',nullif(c.author_name,'')) ORDER BY c.created_at,c.id)
      FROM public.next_step_comments l JOIN public.comments c ON c.id=l.comment_id WHERE l.next_step_id=s.id),
    'requesters',(SELECT coalesce(jsonb_agg(a.name ORDER BY a.first_at,a.name),'[]') FROM (
      SELECT c.author_name AS name, min(c.created_at) AS first_at FROM public.next_step_comments l JOIN public.comments c ON c.id=l.comment_id
      WHERE l.next_step_id=s.id AND c.author_name<>'' GROUP BY c.author_name) a),
    'citations',(SELECT coalesce(jsonb_agg(jsonb_build_object('ruleId',r.id,'title',r.title) ORDER BY t.created_at,r.id),'[]')
      FROM public.next_step_rule_citations t JOIN public.brain_rules r ON r.id=t.rule_id WHERE t.next_step_id=s.id),
    'conflict',CASE WHEN s.conflict_question IS NOT NULL THEN jsonb_build_object('ruleId',s.conflict_rule_id,'ruleTitle',cr.title,
      'question',s.conflict_question,'decision',s.conflict_decision) END
  ) ORDER BY s.created_at,(SELECT min(c.created_at) FROM public.next_step_comments l JOIN public.comments c ON c.id=l.comment_id
    WHERE l.next_step_id=s.id),s.id) FROM public.next_steps s LEFT JOIN public.brain_rules cr ON cr.id=s.conflict_rule_id
    WHERE s.project_key=p_project AND s.status<>'done'),'[]');
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sync_next_steps(text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.sync_next_steps(text) TO service_role;
`

// Migration 0055 (studio backend): agent runs, one per agent per share, derived
// from feedback_events in the given projects, newest first. Steps and the outcome
// use the agent's comment events (presence updates only widen start and end).
// Running matches project_activity's live agent: seen since p_live_since on a live share.
// shortcut: history lives in feedback_events and goes if shares are ever purged; move runs to their own table before purging shares.
export const studioAgentRunsSql = `
CREATE FUNCTION public.agent_runs(p_projects text[], p_live_since timestamptz, p_limit integer)
RETURNS TABLE(share_id uuid, project_key text, agent_id text, started_at timestamptz, ended_at timestamptz,
  steps integer, comments_completed integer, outcome text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.share_id, r.project_key, r.agent_id, r.started_at, r.ended_at, r.steps, r.comments_completed,
    CASE WHEN r.live AND a.last_seen_at > p_live_since THEN 'running'
      WHEN r.last_event='comment.ready_for_testing' THEN 'completed'
      WHEN r.last_event='comment.blocked' THEN 'blocked' ELSE 'stopped' END
  FROM (
    SELECT s.id AS share_id, s.project_id AS project_key, e.actor_id AS agent_id,
      s.revoked_at IS NULL AND s.expires_at > now() AS live,
      min(e.created_at) AS started_at, max(e.created_at) AS ended_at,
      (count(*) FILTER (WHERE e.event_type LIKE 'comment.%'))::integer AS steps,
      (count(DISTINCT e.comment_id) FILTER (WHERE e.event_type='comment.ready_for_testing'))::integer AS comments_completed,
      (array_agg(e.event_type ORDER BY e.id DESC) FILTER (WHERE e.event_type LIKE 'comment.%'))[1] AS last_event
    FROM public.feedback_shares s JOIN public.feedback_events e ON e.share_id=s.id
    WHERE s.project_id = ANY(p_projects) AND e.actor_type='agent'
    GROUP BY s.id, e.actor_id
  ) r LEFT JOIN public.agent_presence a ON a.share_id=r.share_id AND a.agent_id=r.agent_id
  ORDER BY r.started_at DESC, r.share_id, r.agent_id
  LIMIT p_limit;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.agent_runs(text[], timestamptz, integer) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.agent_runs(text[], timestamptz, integer) TO service_role;
`

// Migration 0055 (studio backend): direct send. A terminal registers a listener
// over MCP and polls it; a project member sends one comment at a time to it.
// Sender, listener owner, connection, repository, plan and the comment's content
// are rechecked at send, at receipt and before every progress write, and a send
// accepts pending feedback as the sender's review decision. A received dispatch
// becomes an MCP work session (mcp_prepare_work) and replays until finished.
export const studioAgentDispatchSql = `
GRANT ALL ON public.agent_listeners, public.agent_dispatches TO service_role;
--> statement-breakpoint
CREATE FUNCTION public.agent_dispatch_actor(p_project text,p_actor uuid,p_capability text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE role text;
BEGIN
  role:=public.lock_feedback_actor(p_project,p_actor,p_capability);
  PERFORM 1 FROM auth.users WHERE id=p_actor AND deleted_at IS NULL AND (banned_until IS NULL OR banned_until<now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN role;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_comment_fingerprint(c public.comments) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT md5(jsonb_build_array(c.project_id,c.comment,c.url,c.element,c.x,c.y,c.target_type,c.anchor,c.image_url,c.screenshot_storage_path,c.visibility)::text)
$$;
--> statement-breakpoint
CREATE FUNCTION public.agent_listener_access(l public.agent_listeners) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM public.agent_dispatch_actor(l.project_key,l.user_id,'agent:operate');
  PERFORM public.mcp_require_connection(l.connection_id,l.user_id,'crrt:implement');
  PERFORM public.cloud_validate_write(public.cloud_owner(l.project_key));
  PERFORM 1 FROM public.project_repo_configs WHERE project_key=l.project_key AND repo_url=l.repo_url FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'repository_changed'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_listener_register(p_actor uuid,p_connection uuid,p_id uuid,p_project text,p_label text,p_repo text,p_senders uuid[])
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE l public.agent_listeners; member uuid; role text;
BEGIN
  role:=public.agent_dispatch_actor(p_project,p_actor,'agent:operate');
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:implement');
  PERFORM public.cloud_validate_write(public.cloud_owner(p_project));
  PERFORM 1 FROM public.project_repo_configs WHERE project_key=p_project AND repo_url=p_repo AND repo_url IS NOT NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'repository_mismatch'; END IF;
  IF cardinality(p_senders) IS NULL OR cardinality(p_senders)<1 OR cardinality(p_senders)>50 OR NOT p_actor=ANY(p_senders) THEN RAISE EXCEPTION 'invalid_senders'; END IF;
  FOREACH member IN ARRAY p_senders LOOP
    IF member<>p_actor AND role<>'admin' THEN RAISE EXCEPTION 'forbidden'; END IF;
    PERFORM public.agent_dispatch_actor(p_project,member,'agent:operate');
  END LOOP;
  PERFORM pg_advisory_xact_lock(hashtextextended('listener:'||p_connection::text,0));
  SELECT * INTO l FROM public.agent_listeners WHERE id=p_id FOR UPDATE;
  IF FOUND THEN
    IF l.connection_id<>p_connection OR l.project_key<>p_project OR l.user_id<>p_actor OR l.repo_url<>p_repo THEN RAISE EXCEPTION 'listener_conflict'; END IF;
    UPDATE public.agent_listeners SET label=p_label,sender_ids=p_senders,stopped=false,heartbeat_at=clock_timestamp() WHERE id=p_id RETURNING * INTO l;
  ELSE
    IF (SELECT count(*) FROM public.agent_listeners WHERE connection_id=p_connection AND NOT stopped
      AND heartbeat_at>=clock_timestamp()-interval '60 seconds')>=8 THEN RAISE EXCEPTION 'listener_limit'; END IF;
    INSERT INTO public.agent_listeners(id,connection_id,project_key,user_id,label,repo_url,sender_ids)
      VALUES(p_id,p_connection,p_project,p_actor,p_label,p_repo,p_senders) RETURNING * INTO l;
  END IF;
  RETURN jsonb_build_object('listenerId',l.id,'projectId',l.project_key,'label',l.label,'repoUrl',l.repo_url);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_dispatch_send(p_actor uuid,p_project text,p_listener uuid,p_comment uuid,p_expected timestamptz,p_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE l public.agent_listeners; c public.comments; d public.agent_dispatches; fingerprint text;
BEGIN
  PERFORM public.agent_dispatch_actor(p_project,p_actor,'feedback:manage');
  PERFORM pg_advisory_xact_lock(hashtextextended('send:'||p_actor::text||':'||p_key::text,0));
  fingerprint:=md5(jsonb_build_array(p_project,p_listener,p_comment,p_expected)::text);
  -- A retry with the same key gets the first answer, even once the listener or its connection is gone.
  SELECT * INTO d FROM public.agent_dispatches WHERE sender_id=p_actor AND request_key=p_key;
  IF FOUND THEN
    IF d.request_hash<>fingerprint THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
    RETURN jsonb_build_object('dispatchId',d.id,'state',d.state);
  END IF;
  PERFORM public.cloud_validate_write(public.cloud_owner(p_project));
  SELECT * INTO l FROM public.agent_listeners WHERE id=p_listener AND project_key=p_project FOR UPDATE;
  IF NOT FOUND OR NOT p_actor=ANY(l.sender_ids) THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM public.agent_listener_access(l);
  IF l.stopped OR l.heartbeat_at<clock_timestamp()-interval '60 seconds' THEN RAISE EXCEPTION 'listener_offline'; END IF;
  -- Reviews take the GitHub fence before the comment row (mutate_actor_feedback); the same order avoids deadlocks.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:'||p_project,0));
  SELECT * INTO c FROM public.comments WHERE id=p_comment AND project_id=p_project FOR UPDATE;
  IF NOT FOUND OR c.updated_at IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'feedback_changed'; END IF;
  -- A comment left with a stopped or offline terminal may be sent elsewhere; claimed ones still fail eligibility below.
  UPDATE public.agent_dispatches x SET state='cancelled',reason='listener_offline' FROM public.agent_listeners o
    WHERE x.comment_id=c.id AND x.state IN ('queued','received') AND o.id=x.listener_id AND o.id<>l.id
      AND (o.stopped OR o.heartbeat_at<clock_timestamp()-interval '60 seconds');
  IF EXISTS(SELECT 1 FROM public.agent_dispatches WHERE comment_id=c.id AND state IN ('queued','received')) THEN RAISE EXCEPTION 'already_sent'; END IF;
  IF c.status NOT IN ('pending','approved') OR coalesce(c.implementation_status,'unassigned')<>'unassigned' OR c.claimed_by_agent_id IS NOT NULL THEN RAISE EXCEPTION 'feedback_not_eligible'; END IF;
  -- Sending is the authenticated human review decision, never model inference.
  PERFORM public.mutate_actor_feedback(p_project,p_actor,p_comment,jsonb_build_object('status','approved'));
  INSERT INTO public.agent_dispatches(listener_id,project_key,comment_id,sender_id,request_key,request_hash,content_hash)
    VALUES(l.id,p_project,c.id,p_actor,p_key,fingerprint,public.agent_comment_fingerprint(c)) RETURNING * INTO d;
  RETURN jsonb_build_object('dispatchId',d.id,'state',d.state);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_dispatch_validate(d public.agent_dispatches,l public.agent_listeners) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE c public.comments;
BEGIN
  PERFORM public.agent_listener_access(l);
  PERFORM public.agent_dispatch_actor(d.project_key,d.sender_id,'feedback:manage');
  IF NOT d.sender_id=ANY(l.sender_ids) THEN RAISE EXCEPTION 'sender_removed'; END IF;
  IF l.stopped OR d.state='cancelled' THEN RAISE EXCEPTION 'listener_stopped'; END IF;
  SELECT * INTO c FROM public.comments WHERE id=d.comment_id AND project_id=d.project_key FOR UPDATE;
  IF NOT FOUND OR c.status<>'approved' OR public.agent_comment_fingerprint(c)<>d.content_hash THEN RAISE EXCEPTION 'feedback_changed'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_listener_poll(p_actor uuid,p_connection uuid,p_id uuid,p_share jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE l public.agent_listeners; d public.agent_dispatches; work uuid; failure text;
BEGIN
  SELECT * INTO l FROM public.agent_listeners WHERE id=p_id AND user_id=p_actor AND connection_id=p_connection;
  IF NOT FOUND THEN RAISE EXCEPTION 'listener_not_found'; END IF;
  PERFORM public.agent_listener_access(l);
  SELECT * INTO l FROM public.agent_listeners WHERE id=p_id FOR UPDATE;
  IF l.stopped THEN RAISE EXCEPTION 'listener_stopped'; END IF;
  UPDATE public.agent_listeners SET heartbeat_at=clock_timestamp() WHERE id=l.id;
  -- A received work is replayed until finished, including after lost HTTP responses.
  -- A blocked item waits for a human decision, so the queue behind it moves on.
  SELECT x.* INTO d FROM public.agent_dispatches x JOIN public.comments k ON k.id=x.comment_id
    WHERE x.listener_id=l.id AND (x.state='queued' OR x.state='received' AND k.implementation_status IS DISTINCT FROM 'blocked')
    ORDER BY (x.state='received') DESC,x.created_at,x.id LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','waiting'); END IF;
  -- Work is prepared inside the block too: feedback no longer eligible cancels its dispatch instead of failing every poll.
  BEGIN
    PERFORM public.agent_dispatch_validate(d,l);
    IF d.work_id IS NULL THEN
      work:=public.mcp_prepare_work(p_connection,p_actor,l.project_key,ARRAY[d.comment_id],d.id::text,
        encode(sha256(convert_to(d.id::text,'UTF8')),'hex'),p_share);
      UPDATE public.agent_dispatches SET work_id=work,state='received',received_at=clock_timestamp() WHERE id=d.id RETURNING * INTO d;
    END IF;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS failure=MESSAGE_TEXT;
    UPDATE public.agent_dispatches SET state='cancelled',reason=failure WHERE id=d.id;
    RETURN jsonb_build_object('state','cancelled','dispatchId',d.id,'reason',failure);
  END;
  RETURN jsonb_build_object('state','received','dispatchId',d.id,'workId',d.work_id,'projectId',d.project_key,'feedbackId',d.comment_id,'repoUrl',l.repo_url);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_listener_stop(p_actor uuid,p_connection uuid,p_id uuid) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM public.mcp_require_connection(p_connection,p_actor,'crrt:implement');
  UPDATE public.agent_listeners SET stopped=true WHERE id=p_id AND user_id=p_actor AND connection_id=p_connection;
  IF NOT FOUND THEN RAISE EXCEPTION 'listener_not_found'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_dispatch_guard(p_actor uuid,p_connection uuid,p_work uuid,p_op text) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE l public.agent_listeners; d public.agent_dispatches;
BEGIN
  SELECT * INTO d FROM public.agent_dispatches WHERE work_id=p_work;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO l FROM public.agent_listeners WHERE id=d.listener_id FOR UPDATE;
  IF l.user_id<>p_actor OR l.connection_id<>p_connection THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF d.state='completed' AND p_op<>'complete' THEN RAISE EXCEPTION 'dispatch_completed'; END IF;
  PERFORM public.agent_dispatch_validate(d,l);
  UPDATE public.agent_listeners SET heartbeat_at=clock_timestamp() WHERE id=l.id;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.agent_dispatch_progress() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.implementation_status IN ('ready_for_testing','done') THEN
    UPDATE public.agent_dispatches SET state=CASE state WHEN 'received' THEN 'completed' ELSE 'cancelled' END,
      reason=CASE state WHEN 'queued' THEN 'review_changed' END WHERE comment_id=NEW.id AND state IN ('queued','received');
  ELSIF NEW.status IS DISTINCT FROM 'approved' THEN
    UPDATE public.agent_dispatches SET state='cancelled',reason='review_changed' WHERE comment_id=NEW.id AND state IN ('queued','received');
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER agent_dispatch_progress AFTER UPDATE OF status,implementation_status ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.agent_dispatch_progress();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.agent_dispatch_actor(text,uuid,text), public.agent_comment_fingerprint(public.comments), public.agent_listener_access(public.agent_listeners), public.agent_listener_register(uuid,uuid,uuid,text,text,text,uuid[]), public.agent_dispatch_send(uuid,text,uuid,uuid,timestamptz,uuid), public.agent_dispatch_validate(public.agent_dispatches,public.agent_listeners), public.agent_listener_poll(uuid,uuid,uuid,jsonb), public.agent_listener_stop(uuid,uuid,uuid), public.agent_dispatch_guard(uuid,uuid,uuid,text), public.agent_dispatch_progress() FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.agent_dispatch_actor(text,uuid,text), public.agent_comment_fingerprint(public.comments), public.agent_listener_access(public.agent_listeners), public.agent_listener_register(uuid,uuid,uuid,text,text,text,uuid[]), public.agent_dispatch_send(uuid,text,uuid,uuid,timestamptz,uuid), public.agent_dispatch_validate(public.agent_dispatches,public.agent_listeners), public.agent_listener_poll(uuid,uuid,uuid,jsonb), public.agent_listener_stop(uuid,uuid,uuid), public.agent_dispatch_guard(uuid,uuid,uuid,text), public.agent_dispatch_progress() TO service_role;
--> statement-breakpoint
` + mcpWorkflowSql
  // The existing work protocol, plus one live check of dispatched work before any claim or progress write.
  .slice(mcpWorkflowSql.indexOf('CREATE FUNCTION public.mcp_work_operation'), mcpWorkflowSql.indexOf('--> statement-breakpoint\nCREATE FUNCTION public.mcp_set_feedback_status'))
  .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
  .replace('  PERFORM public.lock_agent_share(item.id,item.access_token_hash);',
    '  PERFORM public.agent_dispatch_guard(p_actor,p_connection,p_work,p_op);\n  PERFORM public.lock_agent_share(item.id,item.access_token_hash);')

// Migration 0055 (studio backend): the owner deletes a project. Comments have no
// project FK, so they go first and their delete triggers run as on any comment
// delete (extension tombstones, screenshot cleanup, tracker and email fences).
// Widget and Storybook screenshots have no such trigger, so they join the same
// cleanup queue here. The project delete then follows the FKs: members, invites,
// shares, integrations, Storybook connections and the rest cascade; recordings
// and documents keep their rows with the project cleared. Monthly usage and the
// email outbox are kept, as on any comment delete.
export const studioDeleteProjectSql = `
CREATE FUNCTION public.delete_owned_project(p_project text, p_actor uuid)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.projects p WHERE p.public_key=p_project FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key=p_project AND m.user_id=p_actor AND m.is_owner) THEN
    RETURN 'forbidden';
  END IF;
  -- Waits for any tracker export in flight on this project's comments.
  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:'||p_project,0));
  INSERT INTO public.extension_image_cleanup_jobs(storage_path)
    SELECT c.screenshot_storage_path FROM public.comments c
    WHERE c.project_id=p_project AND c.source<>'extension' AND c.screenshot_storage_path IS NOT NULL
  ON CONFLICT (storage_path) DO NOTHING;
  DELETE FROM public.comments c WHERE c.project_id=p_project;
  DELETE FROM public.notifications n WHERE n.payload->>'projectKey'=p_project;
  DELETE FROM public.projects p WHERE p.public_key=p_project;
  RETURN 'deleted';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.delete_owned_project(text, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.delete_owned_project(text, uuid) TO service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
`

// Public project keys identify existing rows and do not grant ownership.
export const widgetProjectClaimGuardSql = `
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
`

export const widgetProjectClaimGrantsSql = `
REVOKE ALL ON FUNCTION public.claim_project(uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.claim_project(uuid, text, text) TO service_role;
`

// Bind invite acceptance to the recipient's verified identity and current project authority.
export const inviteAcceptanceGuardSql = `
CREATE OR REPLACE FUNCTION public.accept_project_invite_with_seat(p_user uuid, p_email text, p_project text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text;
  v_invite public.project_invites%ROWTYPE;
BEGIN
  -- Serialize with role changes and removals while allowing invite foreign-key checks.
  PERFORM 1 FROM public.projects p WHERE p.public_key = p_project FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT lower(u.email) INTO v_email FROM auth.users u
    WHERE u.id = p_user AND u.email_confirmed_at IS NOT NULL
      AND lower(u.email) = lower(trim(p_email))
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT i.* INTO v_invite FROM public.project_invites i
    WHERE i.project_key = p_project AND i.email = v_email FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_key = p_project AND m.user_id = p_user) THEN
      RETURN null;
    END IF;
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_invite.expires_at <= now() OR NOT EXISTS (
    SELECT 1 FROM public.project_members m
    WHERE m.project_key = p_project AND m.user_id = v_invite.invited_by AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  DELETE FROM public.project_invites i WHERE i.project_key = v_invite.project_key AND i.email = v_invite.email;
  INSERT INTO public.project_members (project_key, user_id, role)
    VALUES (v_invite.project_key, p_user, v_invite.role) ON CONFLICT DO NOTHING;
  RETURN v_invite.invited_by;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.accept_project_invite_with_seat(uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.accept_project_invite_with_seat(uuid, text, text) TO service_role;
`

// Resolve widget credentials against the current Auth account in the database.
export const widgetSessionAccountGuardSql = `
CREATE FUNCTION public.exchange_widget_handoff(
  p_code_hash text, p_state_hash text, p_pkce_challenge text, p_project text,
  p_origin text, p_connection uuid, p_token_hash text
)
RETURNS TABLE (user_id uuid, project_key text, origin text, display_name text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  -- Hold the Auth row through consumption so a concurrent account update is serialized.
  WITH active_account AS MATERIALIZED (
    SELECT u.id FROM auth.users u
    JOIN public.widget_auth_sessions s ON s.user_id = u.id
    WHERE s.code_hash = p_code_hash AND s.token_hash IS NULL
      AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= clock_timestamp())
    FOR SHARE OF u
  )
  UPDATE public.widget_auth_sessions s SET token_hash = p_token_hash
  FROM active_account a
  WHERE s.user_id = a.id AND s.code_hash = p_code_hash AND s.state_hash = p_state_hash
    AND s.pkce_challenge = p_pkce_challenge AND s.project_key = p_project AND s.origin = p_origin
    AND s.storybook_connection_id IS NOT DISTINCT FROM p_connection
    AND s.token_hash IS NULL AND s.handoff_expires_at > clock_timestamp()
  RETURNING s.user_id, s.project_key, s.origin, s.display_name, s.expires_at;
$$;
--> statement-breakpoint
CREATE FUNCTION public.read_widget_session(p_token_hash text, p_origin text, p_connection uuid)
RETURNS TABLE (user_id uuid, project_key text, origin text, display_name text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_id, s.project_key, s.origin, s.display_name, s.expires_at
  FROM public.widget_auth_sessions s
  JOIN auth.users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.origin = p_origin AND s.expires_at > clock_timestamp()
    AND s.storybook_connection_id IS NOT DISTINCT FROM p_connection
    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= clock_timestamp());
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.exchange_widget_handoff(text, text, text, text, text, uuid, text),
  public.read_widget_session(text, text, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.exchange_widget_handoff(text, text, text, text, text, uuid, text),
  public.read_widget_session(text, text, uuid) TO service_role;
`

const backendFunctionSignatures = `    'public.write_github_repo_connection_if_admin(text, uuid, integer, text, text, text, text)',
    'public.update_comment_review_status(uuid, text, text)',
    'public.claim_comment_github_issue(uuid, text, uuid, integer, boolean)',
    'public.finalize_comment_github_issue(uuid, text, uuid, integer, text, timestamptz)',
    'public.release_comment_github_issue(uuid, text, uuid)',
    'public.mark_comment_github_issue_uncertain(uuid, text, uuid)',
    'public.reset_comment_github_issue_attempt(uuid, text, uuid)',
    'public.reserve_comment_activity_email(text, integer)',
    'public.release_comment_activity_email_reservation(text, integer)',
    'public.admin_projects_with_comments(integer)',
    'public.admin_user_project_counts()'`

// Limit these functions to the service role instead of PUBLIC, anon and authenticated.
export const backendFunctionGrantsSql = `
DO $$
DECLARE
  v_name text;
  v_function regprocedure;
  v_revokees text;
BEGIN
  SELECT concat_ws(', ', 'PUBLIC', string_agg(quote_ident(rolname), ', ')) INTO v_revokees
    FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated');

  FOREACH v_name IN ARRAY ARRAY[
${backendFunctionSignatures}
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
`

// PostgreSQL only warns when a role cannot change a grant, so confirm the result and stop the deploy if it differs.
export const backendFunctionGrantsCheckSql = `
DO $$
DECLARE
  v_problems text;
BEGIN
  SELECT string_agg(format('%s owned by %I: %s %s execute', p.oid::regprocedure, pg_get_userbyid(p.proowner),
      r.name, CASE WHEN r.allowed THEN 'cannot' ELSE 'can' END), '; ' ORDER BY f.position, r.name)
    INTO v_problems
  FROM unnest(ARRAY[
${backendFunctionSignatures}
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
`

// Removing a member also cancels their pending invites, under the project lock the wrapper already holds.
export const memberRemovalInvitesSql = `
CREATE OR REPLACE FUNCTION public.remove_project_member_unfenced(
  p_project_key text,
  p_actor_user_id uuid,
  p_target_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_role text;
  v_role text;
  v_is_owner boolean;
BEGIN
  PERFORM 1
  FROM public.project_members AS member
  WHERE member.project_key = p_project_key
  ORDER BY member.user_id
  FOR UPDATE;

  SELECT member.role
  INTO v_actor_role
  FROM public.project_members AS member
  WHERE member.project_key = p_project_key AND member.user_id = p_actor_user_id;

  IF v_actor_role IS NULL OR v_actor_role <> 'admin' THEN
    RETURN 'forbidden';
  END IF;

  SELECT member.role, member.is_owner
  INTO v_role, v_is_owner
  FROM public.project_members AS member
  WHERE member.project_key = p_project_key AND member.user_id = p_target_user_id;

  IF v_role IS NULL THEN
    RETURN 'not_found';
  END IF;

  IF v_is_owner THEN
    RETURN 'owner_protected';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('crrt-github-issue:' || p_project_key, 0));

  UPDATE public.comments AS comment
  SET github_issue_lease_token = NULL, github_issue_lease_expires_at = NULL
  WHERE comment.project_id = p_project_key
    AND comment.github_issue_number IS NULL
    AND comment.github_issue_uncertain_at IS NULL
    AND comment.github_issue_lease_expires_at <= now();

  IF EXISTS (
    SELECT 1
    FROM public.comments AS comment
    WHERE comment.project_id = p_project_key
      AND comment.github_issue_number IS NULL
      AND (
        comment.github_issue_lease_token IS NOT NULL
        OR comment.github_issue_uncertain_at IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'github_issue_creation_in_progress';
  END IF;

  DELETE FROM public.project_members AS member
  WHERE member.project_key = p_project_key AND member.user_id = p_target_user_id;

  DELETE FROM public.project_invites AS invite
  USING auth.users AS account
  WHERE invite.project_key = p_project_key
    AND account.id = p_target_user_id
    AND invite.email = lower(account.email);

  RETURN 'removed';
END;
$$;
`

// Every stored screenshot lives in the same private bucket, so the 0040 trigger now covers comments from any source.
// Project deletion leaves queueing to it: a file queued before its comment is locked can deadlock with another delete.
export const storedScreenshotCleanupSql = `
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
`

// Guests only ever hold bell notifications for Shared comments. Each step locks project, comment, then notification.
export const guestCommentNotificationsSql = `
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
`

// A project document follows its creator only while they are an admin or member of that project.
// Otherwise the project's admins have control. Both the API and document_command work this out from current roles.
export const documentOwnershipSql = [
  documentsSql.slice(documentsSql.indexOf('CREATE FUNCTION public.document_command('), documentsSql.indexOf('--> statement-breakpoint\nREVOKE ALL'))
    .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replace('v_project text;', 'v_project text; v_home text; v_creator_active boolean;')
    .replace("  IF p_actor IS NOT NULL AND p_actor=coalesce(d.created_by,old.owner_id) THEN v_role:='admin';", `  -- Not v_project: an assign names its target there, and roles in the target give no control yet.
  v_home:=CASE WHEN d.id IS NULL THEN old.project_id ELSE d.project_id END;
  v_creator_active:=v_home IS NULL OR EXISTS(SELECT 1 FROM public.project_members c WHERE c.project_key=v_home AND c.user_id=coalesce(d.created_by,old.owner_id) AND c.role IN ('admin','member'));
  IF v_creator_active AND p_actor=coalesce(d.created_by,old.owner_id) THEN v_role:='admin';
  ELSIF NOT v_creator_active AND m.role='admin' THEN v_role:='admin';`).trim(),
  memberRemovalInvitesSql.replace("  RETURN 'removed';", `  DELETE FROM public.document_invites AS invite
  USING public.documents AS document, auth.users AS account
  WHERE document.id = invite.document_id
    AND document.project_id = p_project_key
    AND account.id = p_target_user_id
    AND invite.email = lower(account.email);

  RETURN 'removed';`).trim(),
  `-- One page of the documents someone can open, with the role document_command gives them. Hidden documents never affect a page.
-- p_scope: 'all', 'mine', or null for created and invited documents. A project replaces the null scope.
CREATE FUNCTION public.list_documents(p_actor uuid,p_project text,p_scope text,p_offset integer)
RETURNS TABLE(id uuid,project_id text,access_mode text,title text,version integer,published_revision integer,share_key uuid,sharing boolean,password_hash text,archived boolean,updated_at timestamptz,role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  RETURN QUERY
  -- IN lets Postgres look invites up in a hash. Joining them compared every document with every invite.
  SELECT d.id,d.project_id,d.access_mode,
    CASE WHEN a.role IN ('guest','reader') THEN (SELECT r.title FROM public.document_revisions r WHERE r.document_id=d.id AND r.number=d.published_revision) ELSE d.title END,
    d.version,d.published_revision,d.share_key,d.sharing,d.password_hash,d.archived,d.updated_at,a.role
  FROM public.documents d
  LEFT JOIN public.project_members m ON m.project_key=d.project_id AND m.user_id=p_actor
  LEFT JOIN public.project_members c ON c.project_key=d.project_id AND c.user_id=d.created_by AND c.role IN ('admin','member')
  CROSS JOIN LATERAL (SELECT CASE
    WHEN d.created_by=p_actor AND (d.project_id IS NULL OR c.role IS NOT NULL) THEN 'admin'
    WHEN m.role='admin' AND c.role IS NULL THEN 'admin'
    WHEN d.access_mode='project' THEN m.role
    WHEN d.access_mode='private' AND d.id IN (SELECT i.document_id FROM public.document_invites i JOIN auth.users u ON i.email=lower(u.email) WHERE u.id=p_actor) THEN 'reader' END AS role) a
  WHERE (p_project IS NULL OR d.project_id=p_project)
    AND (p_scope IS DISTINCT FROM 'mine' OR d.created_by=p_actor)
    AND (p_project IS NOT NULL OR p_scope IS NOT NULL OR d.created_by=p_actor
      OR d.id IN (SELECT i.document_id FROM public.document_invites i JOIN auth.users u ON i.email=lower(u.email) WHERE u.id=p_actor))
    AND (a.role IN ('admin','member') OR (a.role IN ('guest','reader') AND NOT d.archived AND d.published_revision IS NOT NULL))
  ORDER BY d.updated_at DESC,d.id LIMIT 50 OFFSET p_offset;
END;
$$;`,
  'REVOKE ALL ON FUNCTION public.document_command(uuid,uuid,text,jsonb,text,text,integer), public.remove_project_member_unfenced(text,uuid,uuid), public.list_documents(uuid,text,text,integer) FROM PUBLIC,anon,authenticated;',
  'GRANT EXECUTE ON FUNCTION public.document_command(uuid,uuid,text,jsonb,text,text,integer), public.remove_project_member_unfenced(text,uuid,uuid), public.list_documents(uuid,text,text,integer) TO service_role;',
  "NOTIFY pgrst, 'reload schema';",
].join('\n--> statement-breakpoint\n')

// Only an admin of its project moves a document out, and one that admins took over always stays in a project.
export const documentsLeavingProjectsSql = [
  documentOwnershipSql.slice(0, documentOwnershipSql.indexOf('--> statement-breakpoint'))
    .replace("    WHEN 'assign' THEN\n", `    WHEN 'assign' THEN
      IF d.project_id IS NOT NULL AND d.project_id IS DISTINCT FROM p_input->>'projectId' THEN
        IF m.role IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'project_admin_required'; END IF;
        IF p_input->>'projectId' IS NULL AND NOT v_creator_active THEN RAISE EXCEPTION 'document_needs_project'; END IF;
      END IF;
`)
    .replace("    PERFORM public.cloud_require_write(coalesce(public.cloud_owner(d.project_id),d.created_by));", `    -- These documents block deleting the project, so removing them can't depend on an active plan.
    IF p_action<>'delete' OR v_creator_active THEN PERFORM public.cloud_require_write(coalesce(public.cloud_owner(d.project_id),d.created_by)); END IF;`).trim(),
  storedScreenshotCleanupSql.slice(0, storedScreenshotCleanupSql.indexOf('--> statement-breakpoint'))
    .replace('\nBEGIN', '\nDECLARE v_documents integer;\nBEGIN')
    .replace('  -- Waits for any tracker export', `  -- Without a project these would go back to creators who no longer control them.
  -- Raised, not returned: code from before this check reads any other status as deleted.
  SELECT count(*) INTO v_documents FROM public.documents d WHERE d.project_id=p_project AND NOT EXISTS (
    SELECT 1 FROM public.project_members c WHERE c.project_key=p_project AND c.user_id=d.created_by AND c.role IN ('admin','member'));
  IF v_documents>0 THEN RAISE EXCEPTION 'project_has_documents:%', v_documents; END IF;
  -- Waits for any tracker export`).trim(),
].join('\n--> statement-breakpoint\n')

// mcp_reserve with a chosen window that starts at the first use. Returns 0, or the seconds until the window ends.
export const mcpReserveWindowSql = `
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
`

// At most 50 agents per share. Agents not seen for 90 seconds (AGENT_LIVE_MS) make room, longest silent first.
export const agentPresenceLimitSql = [
  projectPrivacyAgentSql.slice(projectPrivacyAgentSql.indexOf('CREATE FUNCTION public.write_agent_presence('), projectPrivacyAgentSql.indexOf('--> statement-breakpoint\nREVOKE ALL'))
    .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replace("  -- Serialize first insert as well as updates for this share/agent.\n", "  -- One writer per share, so agents arriving together cannot pass the cap.\n")
    .replace(" || ':' || p_agent,0)", ',0)')
    .replace('  INSERT INTO public.agent_presence', `  IF v_previous.agent_id IS NULL THEN
    -- Nothing shows an agent this long silent, and its events stay.
    DELETE FROM public.agent_presence a WHERE a.share_id=p_share AND a.last_seen_at < clock_timestamp()-interval '90 seconds'
      AND a.agent_id IN (SELECT o.agent_id FROM public.agent_presence o WHERE o.share_id=p_share ORDER BY o.last_seen_at DESC,o.agent_id OFFSET 49);
    IF (SELECT count(*) FROM public.agent_presence a WHERE a.share_id=p_share) >= 50 THEN RAISE EXCEPTION 'agent_limit_reached'; END IF;
  END IF;
  INSERT INTO public.agent_presence`).trim(),
  studioAgentDispatchSql.slice(studioAgentDispatchSql.indexOf('CREATE OR REPLACE FUNCTION public.mcp_work_operation('))
    .replace(/  (PERFORM public\.write_agent_presence\(item\.id,item\.access_token_hash,agent,CASE .*)\n/, `  -- The work stays recorded even when its presence cannot be stored.
  BEGIN
    $1
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
`).replace(/--> statement-breakpoint\s*$/, '').trim(),
  'REVOKE ALL ON FUNCTION public.write_agent_presence(uuid,text,text,text,text), public.mcp_work_operation(uuid,uuid,uuid,text,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;',
  'GRANT EXECUTE ON FUNCTION public.write_agent_presence(uuid,text,text,text,text), public.mcp_work_operation(uuid,uuid,uuid,text,uuid,text,text,text,text) TO service_role;',
].join('\n--> statement-breakpoint\n')

// Counts each update once its share is checked, including those that come with work. The exception in mcp_work_operation keeps that work.
export const agentPresenceRateSql = [
  agentPresenceLimitSql.slice(0, agentPresenceLimitSql.indexOf('--> statement-breakpoint'))
    .replace('v_previous public.agent_presence%ROWTYPE;', 'v_previous public.agent_presence%ROWTYPE; v_wait integer;')
    .replace('  SELECT a.* INTO v_previous', `  v_wait := public.mcp_reserve_window('agent-presence:' || p_share::text,120,interval '1 minute');
  IF v_wait > 0 THEN RAISE EXCEPTION 'rate_limited' USING DETAIL=v_wait::text; END IF;
  SELECT a.* INTO v_previous`).trim(),
  'REVOKE ALL ON FUNCTION public.write_agent_presence(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;',
  'GRANT EXECUTE ON FUNCTION public.write_agent_presence(uuid,text,text,text,text) TO service_role;',
].join('\n--> statement-breakpoint\n')

// Only the service role uses these tables. Row-level security already blocks the client roles.
export const projectEmailGrantsSql = `
REVOKE ALL ON TABLE public.project_invites, public.mcp_limits FROM PUBLIC,anon,authenticated;
`

// An expired invite gives no access, so it doesn't stop someone from finding the project or asking to join it.
export const domainAccessExpiredInvitesSql = `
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
`
