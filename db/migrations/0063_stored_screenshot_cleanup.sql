CREATE OR REPLACE TRIGGER comments_extension_image_cleanup AFTER DELETE ON public.comments
FOR EACH ROW WHEN (OLD.screenshot_storage_path IS NOT NULL)
EXECUTE FUNCTION public.enqueue_extension_image_cleanup();
