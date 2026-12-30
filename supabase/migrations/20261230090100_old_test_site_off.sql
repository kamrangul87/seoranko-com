-- The old test account's copy of a site that is connected again on its real
-- account. Data only: the site, its crawls and its history stay.
-- Monitoring off is the same row the owner's Monitoring setting writes.
INSERT INTO public.notification_preferences (site_id, user_id, monitoring_enabled)
SELECT id, user_id, false FROM public.connected_sites
WHERE id = 'eb47f4d2-af23-4e8d-a84b-1bf1582b5208' AND user_id IS NOT NULL
ON CONFLICT (site_id) DO UPDATE SET monitoring_enabled = false, updated_at = now();

INSERT INTO public.crawl_schedule (site_id, user_id, skip_reason)
SELECT id, user_id, 'switched_off' FROM public.connected_sites
WHERE id = 'eb47f4d2-af23-4e8d-a84b-1bf1582b5208' AND user_id IS NOT NULL
ON CONFLICT (site_id) DO UPDATE
SET next_crawl_at = NULL, every_days = NULL, skip_reason = 'switched_off', updated_at = now();
