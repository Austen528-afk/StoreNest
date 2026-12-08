-- Production-only column compatibility for the isolated CI fixture.
-- Read-only Primary metadata comparison identified these two columns missing
-- from the repository-reconstructed baseline. Never apply to Primary/DEMO S.
ALTER TABLE public.business_items
 ADD COLUMN IF NOT EXISTS approval_note text,
 ADD COLUMN IF NOT EXISTS fashion_color_sets jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Hosted Primary approval columns are non-nullable; the historical HQ fixture
-- created them as nullable, so mirror production in the test database only.
UPDATE public.business_items SET approval_status='pending' WHERE approval_status IS NULL;
UPDATE public.business_items SET legitimacy_passed=false WHERE legitimacy_passed IS NULL;
UPDATE public.business_items SET safety_passed=false WHERE safety_passed IS NULL;
ALTER TABLE public.business_items
 ALTER COLUMN approval_status SET NOT NULL,
 ALTER COLUMN legitimacy_passed SET NOT NULL,
 ALTER COLUMN safety_passed SET NOT NULL;
