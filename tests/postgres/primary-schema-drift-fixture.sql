-- Production-only column compatibility for the isolated CI fixture.
-- Read-only Primary metadata comparison identified these two columns missing
-- from the repository-reconstructed baseline. Never apply to Primary/DEMO S.
ALTER TABLE public.business_items
 ADD COLUMN IF NOT EXISTS approval_note text,
 ADD COLUMN IF NOT EXISTS fashion_color_sets jsonb NOT NULL DEFAULT '[]'::jsonb;
