CREATE TABLE "public_image_cleanup_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" text NOT NULL,
	"image_url" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "public_image_cleanup_jobs_attempts_check" CHECK ("public_image_cleanup_jobs"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "public_image_cleanup_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "public_image_cleanup_jobs_due_idx" ON "public_image_cleanup_jobs" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "comments_project_image_idx" ON "comments" USING btree ("project_id","id") WHERE "comments"."image_url" is not null;
--> statement-breakpoint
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
