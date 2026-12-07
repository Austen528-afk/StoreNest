-- Test-only compatibility fields supplied by HQ in the deployed StoreNest schema.
-- Keep this isolated from application migrations.
ALTER TABLE public.business_items
  ADD COLUMN IF NOT EXISTS approval_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS legitimacy_passed boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS safety_passed boolean DEFAULT false;
