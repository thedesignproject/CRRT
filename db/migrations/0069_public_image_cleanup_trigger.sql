CREATE INDEX "comments_project_image_idx" ON "comments" USING btree ("project_id","id") WHERE "comments"."image_url" is not null;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER comments_public_image_cleanup AFTER DELETE ON public.comments
FOR EACH ROW WHEN (OLD.project_id IS NOT NULL AND OLD.image_url IS NOT NULL)
EXECUTE FUNCTION public.enqueue_public_image_cleanup();
