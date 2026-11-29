-- Isolated payment-test project only. This restores the profile columns and
-- least-privilege policies needed by the existing StoreNest checkout, owner,
-- and Publisher flows. Do not apply to production: its historical migrations
-- already define these columns and policies.

-- The synthetic compatibility baseline predates the current Publisher UI.
ALTER TABLE public.publisher_profiles
  ALTER COLUMN id SET DEFAULT pg_catalog.gen_random_uuid();
ALTER TABLE public.publisher_profiles
  ADD COLUMN IF NOT EXISTS referral_code text;
UPDATE public.publisher_profiles
   SET referral_code = pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 10))
 WHERE referral_code IS NULL;
ALTER TABLE public.publisher_profiles
  ALTER COLUMN referral_code SET DEFAULT pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 10)),
  ALTER COLUMN referral_code SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS publisher_profiles_test_referral_code_key
  ON public.publisher_profiles (referral_code);
ALTER TABLE public.publisher_profiles
  ADD COLUMN IF NOT EXISTS referred_by_publisher_id uuid REFERENCES public.publisher_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  ADD COLUMN IF NOT EXISTS terms_version text NOT NULL DEFAULT 'publisher-account-v2',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT pg_catalog.now();

ALTER TABLE public.business_owner_profiles
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT pg_catalog.now();

-- The storefront submits this existing analytics attribution field. It carries
-- no financial authority and is needed for the hosted checkout insert shape.
ALTER TABLE public.storefront_orders
  ADD COLUMN IF NOT EXISTS analytics_session_id uuid;

-- Keep synthetic profile ownership tied to synthetic Supabase Auth users.
DO $constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.publisher_profiles'::regclass
       AND conname = 'publisher_profiles_test_user_id_fkey'
  ) THEN
    ALTER TABLE public.publisher_profiles
      ADD CONSTRAINT publisher_profiles_test_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.business_owner_profiles'::regclass
       AND conname = 'business_owner_profiles_test_user_id_fkey'
  ) THEN
    ALTER TABLE public.business_owner_profiles
      ADD CONSTRAINT business_owner_profiles_test_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
END;
$constraints$;

-- Publisher profile writes are limited to a user's own display name. Status,
-- referral attribution, and the generated referral code stay server-controlled.
ALTER TABLE public.publisher_profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Publishers can read their own profile" ON public.publisher_profiles;
CREATE POLICY "Publishers can read their own profile"
  ON public.publisher_profiles FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "Publishers can create their own profile" ON public.publisher_profiles;
CREATE POLICY "Publishers can create their own profile"
  ON public.publisher_profiles FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "Publishers can update their own profile" ON public.publisher_profiles;
CREATE POLICY "Publishers can update their own profile"
  ON public.publisher_profiles FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
REVOKE ALL PRIVILEGES ON TABLE public.publisher_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.publisher_profiles TO authenticated;
GRANT INSERT (user_id, display_name) ON TABLE public.publisher_profiles TO authenticated;
GRANT UPDATE (display_name, updated_at) ON TABLE public.publisher_profiles TO authenticated;

-- Owners can read their own profile; referral attribution is captured through
-- the trusted registration RPC below and cannot be rewritten from the browser.
ALTER TABLE public.business_owner_profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business owners can read their own profile" ON public.business_owner_profiles;
CREATE POLICY "Business owners can read their own profile"
  ON public.business_owner_profiles FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
REVOKE ALL PRIVILEGES ON TABLE public.business_owner_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.business_owner_profiles TO authenticated;

-- Customers read only their own orders. Business owners read only orders for
-- businesses they own. Checkout remains insert-only from the browser; order
-- progression and payment state changes continue through existing RPCs.
ALTER TABLE public.storefront_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Customers can read their own storefront orders" ON public.storefront_orders;
CREATE POLICY "Customers can read their own storefront orders"
  ON public.storefront_orders FOR SELECT TO authenticated
  USING (customer_user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "Business owners can read their own storefront orders" ON public.storefront_orders;
CREATE POLICY "Business owners can read their own storefront orders"
  ON public.storefront_orders FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.businesses AS business
     WHERE business.id = storefront_orders.business_id
       AND business.owner_id = (SELECT auth.uid())
  ));
DROP POLICY IF EXISTS "Verified customers with profiles can submit orders" ON public.storefront_orders;
CREATE POLICY "Verified customers with profiles can submit orders"
  ON public.storefront_orders FOR INSERT TO authenticated
  WITH CHECK (
    customer_user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.customer_profiles AS customer
       WHERE customer.user_id = (SELECT auth.uid())
    )
    AND status = 'new'
    AND payment_status = CASE WHEN payment_method = 'card' THEN 'pending' ELSE 'unpaid' END
    AND EXISTS (
      SELECT 1 FROM public.businesses AS business
       WHERE business.id = storefront_orders.business_id
         AND business.is_published = true
    )
  );
REVOKE ALL PRIVILEGES ON TABLE public.storefront_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.storefront_orders TO authenticated;

-- Private ledgers are never directly exposed to browser or service-role SQL
-- clients. Privileged payment operations use the existing restricted RPCs.
ALTER TABLE private.publisher_commission_test_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.platform_fee_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.publisher_commissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE private.publisher_commission_test_transactions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE private.platform_fee_obligations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE private.publisher_commissions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

-- These SECURITY DEFINER routines return only the calling Publisher's own
-- referral and commission information. Public wrappers remain invoker-safe.
CREATE OR REPLACE FUNCTION private.lookup_publisher_id_by_referral_code(p_referral_code text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT publisher.id
    FROM public.publisher_profiles AS publisher
   WHERE publisher.status = 'active'
     AND publisher.referral_code = pg_catalog.upper(pg_catalog.btrim(COALESCE(p_referral_code, '')))
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION private.lookup_publisher_id_by_referral_code(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.lookup_publisher_id_by_referral_code(text) TO authenticated;

CREATE OR REPLACE FUNCTION private.register_business_owner_profile(
  p_full_name text,
  p_referral_code text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_full_name text := pg_catalog.btrim(COALESCE(p_full_name, ''));
  v_referrer_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION USING errcode = '28000', message = 'Authentication required.';
  END IF;
  IF pg_catalog.char_length(v_full_name) < 2 OR pg_catalog.char_length(v_full_name) > 100 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'Full name must be between 2 and 100 characters.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.business_owner_profiles AS profile WHERE profile.user_id = v_user_id) THEN
    UPDATE public.business_owner_profiles
       SET full_name = v_full_name, updated_at = pg_catalog.now()
     WHERE user_id = v_user_id;
    RETURN;
  END IF;
  IF NULLIF(pg_catalog.btrim(COALESCE(p_referral_code, '')), '') IS NOT NULL THEN
    v_referrer_id := private.lookup_publisher_id_by_referral_code(p_referral_code);
    IF v_referrer_id IS NULL THEN
      RAISE EXCEPTION USING errcode = '22023', message = 'Publisher referral link is invalid or inactive.';
    END IF;
  END IF;
  INSERT INTO public.business_owner_profiles (user_id, full_name, referred_by_publisher_id)
  VALUES (v_user_id, v_full_name, v_referrer_id);
END;
$function$;
REVOKE ALL ON FUNCTION private.register_business_owner_profile(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.register_business_owner_profile(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.register_business_owner_profile(
  p_full_name text,
  p_referral_code text DEFAULT NULL
)
RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT private.register_business_owner_profile(p_full_name, p_referral_code);
$function$;
REVOKE ALL ON FUNCTION public.register_business_owner_profile(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_business_owner_profile(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION private.get_my_referred_business_accounts()
RETURNS TABLE (
  business_owner_name text,
  registered_at timestamptz,
  store_names text[],
  store_count bigint,
  published_store_count bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT owner_profile.full_name,
         owner_profile.created_at,
         COALESCE(
           pg_catalog.array_agg(NULLIF(pg_catalog.btrim(business.name), '') ORDER BY business.created_at)
             FILTER (WHERE business.id IS NOT NULL AND pg_catalog.btrim(COALESCE(business.name, '')) <> ''),
           ARRAY[]::text[]
         ),
         pg_catalog.count(business.id)::bigint,
         pg_catalog.count(business.id) FILTER (WHERE business.is_published)::bigint
    FROM public.publisher_profiles AS publisher
    JOIN public.business_owner_profiles AS owner_profile
      ON owner_profile.referred_by_publisher_id = publisher.id
    LEFT JOIN public.businesses AS business
      ON business.owner_id = owner_profile.user_id
   WHERE publisher.user_id = auth.uid()
     AND publisher.status = 'active'
   GROUP BY owner_profile.user_id, owner_profile.full_name, owner_profile.created_at
   ORDER BY owner_profile.created_at DESC;
$function$;
REVOKE ALL ON FUNCTION private.get_my_referred_business_accounts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.get_my_referred_business_accounts() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_referred_business_accounts()
RETURNS TABLE (
  business_owner_name text,
  registered_at timestamptz,
  store_names text[],
  store_count bigint,
  published_store_count bigint
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT * FROM private.get_my_referred_business_accounts();
$function$;
REVOKE ALL ON FUNCTION public.get_my_referred_business_accounts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_referred_business_accounts() TO authenticated;

CREATE OR REPLACE FUNCTION private.get_my_publisher_commission_summary()
RETURNS TABLE (
  total_earned numeric,
  pending_commissions numeric,
  total_commissions numeric,
  referred_businesses bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_publisher_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to view Publisher commission information.' USING errcode = '42501';
  END IF;
  SELECT publisher.id INTO v_publisher_id
    FROM public.publisher_profiles AS publisher
   WHERE publisher.user_id = auth.uid();
  IF v_publisher_id IS NULL THEN
    RAISE EXCEPTION 'Publisher profile not found.' USING errcode = '42501';
  END IF;
  RETURN QUERY
  SELECT
    COALESCE(pg_catalog.sum(commission.commission_amount) FILTER (WHERE commission.status = 'earned'), 0)::numeric,
    COALESCE(pg_catalog.sum(commission.commission_amount) FILTER (WHERE commission.status = 'pending'), 0)::numeric,
    COALESCE(pg_catalog.sum(commission.commission_amount), 0)::numeric,
    (SELECT pg_catalog.count(*)::bigint
       FROM public.business_owner_profiles AS owner_profile
      WHERE owner_profile.referred_by_publisher_id = v_publisher_id)
    FROM private.publisher_commissions AS commission
   WHERE commission.publisher_id = v_publisher_id;
END;
$function$;
REVOKE ALL ON FUNCTION private.get_my_publisher_commission_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.get_my_publisher_commission_summary() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_publisher_commission_summary()
RETURNS TABLE (
  total_earned numeric,
  pending_commissions numeric,
  total_commissions numeric,
  referred_businesses bigint
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT * FROM private.get_my_publisher_commission_summary();
$function$;
REVOKE ALL ON FUNCTION public.get_my_publisher_commission_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_publisher_commission_summary() TO authenticated;

CREATE OR REPLACE FUNCTION private.get_my_publisher_commission_records()
RETURNS TABLE (
  business_name text,
  commission_amount numeric,
  payment_type text,
  status text,
  is_test boolean,
  created_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_publisher_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to view Publisher commission information.' USING errcode = '42501';
  END IF;
  SELECT publisher.id INTO v_publisher_id
    FROM public.publisher_profiles AS publisher
   WHERE publisher.user_id = auth.uid();
  IF v_publisher_id IS NULL THEN
    RAISE EXCEPTION 'Publisher profile not found.' USING errcode = '42501';
  END IF;
  RETURN QUERY
  SELECT commission.business_name_snapshot,
         commission.commission_amount,
         commission.payment_method,
         commission.status,
         commission.is_test,
         commission.created_at
    FROM private.publisher_commissions AS commission
   WHERE commission.publisher_id = v_publisher_id
   ORDER BY commission.created_at DESC, commission.id DESC;
END;
$function$;
REVOKE ALL ON FUNCTION private.get_my_publisher_commission_records() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.get_my_publisher_commission_records() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_publisher_commission_records()
RETURNS TABLE (
  business_name text,
  commission_amount numeric,
  payment_type text,
  status text,
  is_test boolean,
  created_at timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT * FROM private.get_my_publisher_commission_records();
$function$;
REVOKE ALL ON FUNCTION public.get_my_publisher_commission_records() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_publisher_commission_records() TO authenticated;
