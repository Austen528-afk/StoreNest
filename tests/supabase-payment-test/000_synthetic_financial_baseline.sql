-- TEST-ONLY hosted Supabase fixture. This is a synthetic compatibility schema,
-- not a recovered or verified production migration baseline. It deliberately
-- reuses Supabase's existing auth schema, auth.uid(), and database roles.
CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA IF NOT EXISTS storenest_private;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE public.publisher_profiles (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active'
);
CREATE TABLE public.business_owner_profiles (
  user_id uuid PRIMARY KEY,
  full_name text NOT NULL,
  referred_by_publisher_id uuid REFERENCES public.publisher_profiles(id) ON DELETE SET NULL
);
CREATE TABLE public.businesses (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  category text NOT NULL DEFAULT 'other',
  description text NOT NULL DEFAULT '',
  logo_url text,
  location text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  website text NOT NULL DEFAULT '',
  operating_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  storefront_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_published boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE TABLE public.business_categories (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  marketplace_category text NOT NULL DEFAULT 'other',
  display_style text NOT NULL DEFAULT 'auto',
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  UNIQUE (business_id, name)
);
CREATE TABLE public.business_items (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  category_id uuid REFERENCES public.business_categories(id) ON DELETE SET NULL,
  item_type text NOT NULL DEFAULT 'product' CHECK (item_type IN ('product', 'service')),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price numeric(12,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  price_range_min numeric(12,2),
  price_range_max numeric(12,2),
  booking_fee numeric(12,2),
  booking_fee_min numeric(12,2),
  booking_fee_max numeric(12,2),
  image_url text,
  media_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  decor_color_sets jsonb NOT NULL DEFAULT '[]'::jsonb,
  fashion_color_sets jsonb NOT NULL DEFAULT '[]'::jsonb,
  customization_options jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_available boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  view_count bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX business_items_synthetic_store_order_idx
  ON public.business_items (business_id, display_order, created_at);
CREATE TABLE public.storefront_orders (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_user_id uuid,
  customer_name text NOT NULL DEFAULT 'Synthetic Customer',
  contact_phone text NOT NULL DEFAULT '+27000000000',
  contact_email text,
  tracking_token text NOT NULL DEFAULT pg_catalog.gen_random_uuid()::text,
  payment_method text NOT NULL CHECK (payment_method IN ('pay_on_collection', 'card')),
  payment_status text NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid', 'pending', 'paid', 'failed', 'refunded')),
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'accepted', 'preparing', 'prepared', 'ready', 'completed', 'cancelled')),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY synthetic_public_business_read ON public.businesses FOR SELECT TO anon, authenticated
  USING (is_published OR owner_id = (SELECT auth.uid()));
CREATE POLICY synthetic_public_category_read ON public.business_categories FOR SELECT TO anon, authenticated
  USING (EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND (b.is_published OR b.owner_id = (SELECT auth.uid()))));
CREATE POLICY synthetic_public_item_read ON public.business_items FOR SELECT TO anon, authenticated
  USING (is_available AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND (b.is_published OR b.owner_id = (SELECT auth.uid()))));
GRANT SELECT ON public.businesses, public.business_categories, public.business_items TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.businesses, public.business_categories, public.business_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.storefront_orders TO authenticated;

CREATE TABLE private.publisher_commission_test_transactions (id uuid PRIMARY KEY);
CREATE TABLE private.platform_fee_obligations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  source_order_id uuid UNIQUE REFERENCES public.storefront_orders(id) ON DELETE RESTRICT,
  source_test_transaction_id uuid UNIQUE REFERENCES private.publisher_commission_test_transactions(id) ON DELETE RESTRICT,
  business_owner_user_id uuid NOT NULL REFERENCES public.business_owner_profiles(user_id) ON DELETE RESTRICT,
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  publisher_id uuid REFERENCES public.publisher_profiles(id) ON DELETE RESTRICT,
  business_name_snapshot text NOT NULL,
  order_amount numeric(12,2) NOT NULL CHECK (order_amount >= 0),
  platform_fee_rate numeric(5,4) NOT NULL CHECK (platform_fee_rate BETWEEN 0 AND 1),
  platform_fee_amount numeric(12,2) NOT NULL CHECK (platform_fee_amount >= 0),
  amount_collected numeric(12,2) NOT NULL DEFAULT 0
    CHECK (amount_collected >= 0 AND amount_collected <= platform_fee_amount),
  fee_status text NOT NULL DEFAULT 'outstanding' CHECK (fee_status IN ('outstanding', 'collected')),
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CHECK ((source_order_id IS NULL) <> (source_test_transaction_id IS NULL)),
  CHECK ((is_test AND source_order_id IS NULL AND source_test_transaction_id IS NOT NULL)
     OR (NOT is_test AND source_order_id IS NOT NULL AND source_test_transaction_id IS NULL)),
  CHECK ((fee_status = 'outstanding' AND amount_collected < platform_fee_amount)
      OR (fee_status = 'collected' AND amount_collected = platform_fee_amount))
);
CREATE TABLE private.publisher_commissions (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  platform_fee_obligation_id uuid NOT NULL UNIQUE REFERENCES private.platform_fee_obligations(id) ON DELETE RESTRICT,
  source_order_id uuid UNIQUE REFERENCES public.storefront_orders(id) ON DELETE RESTRICT,
  source_test_transaction_id uuid UNIQUE REFERENCES private.publisher_commission_test_transactions(id) ON DELETE RESTRICT,
  publisher_id uuid NOT NULL REFERENCES public.publisher_profiles(id) ON DELETE RESTRICT,
  business_owner_user_id uuid NOT NULL REFERENCES public.business_owner_profiles(user_id) ON DELETE RESTRICT,
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  business_name_snapshot text NOT NULL,
  payment_method text NOT NULL CHECK (payment_method IN ('pay_on_collection', 'card')),
  commission_rate numeric(5,4) NOT NULL CHECK (commission_rate BETWEEN 0 AND 1),
  commission_amount numeric(12,2) NOT NULL CHECK (commission_amount >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'earned')),
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  earned_at timestamptz,
  CHECK ((source_order_id IS NULL) <> (source_test_transaction_id IS NULL)),
  CHECK ((is_test AND source_order_id IS NULL AND source_test_transaction_id IS NOT NULL)
      OR (NOT is_test AND source_order_id IS NOT NULL AND source_test_transaction_id IS NULL)),
  CHECK ((status = 'pending' AND earned_at IS NULL) OR (status = 'earned' AND earned_at IS NOT NULL))
);

CREATE OR REPLACE FUNCTION private.guard_publisher_commission_earned()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_fee_status text;
  v_fee_amount numeric(12,2);
  v_collected_amount numeric(12,2);
BEGIN
  IF NEW.status = 'earned' THEN
    SELECT fee.fee_status, fee.platform_fee_amount, fee.amount_collected
      INTO v_fee_status, v_fee_amount, v_collected_amount
    FROM private.platform_fee_obligations AS fee
    WHERE fee.id = NEW.platform_fee_obligation_id
    FOR UPDATE;
    IF NOT FOUND OR v_fee_status IS DISTINCT FROM 'collected'
       OR v_collected_amount < v_fee_amount THEN
      RAISE EXCEPTION 'Publisher commission cannot be earned before StoreNest fee recovery.' USING errcode = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER publisher_commission_requires_fee_recovery
  BEFORE INSERT OR UPDATE OF status, platform_fee_obligation_id ON private.publisher_commissions
  FOR EACH ROW EXECUTE FUNCTION private.guard_publisher_commission_earned();

-- Simulates the effective legacy function and card trigger present in production.
CREATE OR REPLACE FUNCTION private.record_storefront_order_publisher_commission(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_order public.storefront_orders%ROWTYPE;
  v_owner uuid;
  v_name text;
  v_publisher uuid;
  v_fee_id uuid;
  v_fee numeric(12,2);
BEGIN
  SELECT o.* INTO v_order
  FROM public.storefront_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT b.owner_id, b.name, p.referred_by_publisher_id
    INTO v_owner, v_name, v_publisher
  FROM public.businesses b
  LEFT JOIN public.business_owner_profiles p ON p.user_id = b.owner_id
  WHERE b.id = v_order.business_id;
  IF NOT FOUND OR v_order.payment_method <> 'pay_on_collection'
     OR v_order.payment_status <> 'paid' OR v_order.status <> 'completed'
     OR v_publisher IS NULL THEN RETURN; END IF;
  v_fee := pg_catalog.round(v_order.subtotal * 0.05, 2);
  INSERT INTO private.platform_fee_obligations (
    source_order_id, business_owner_user_id, business_id, publisher_id,
    business_name_snapshot, order_amount, platform_fee_rate, platform_fee_amount, is_test
  ) VALUES (p_order_id, v_owner, v_order.business_id, v_publisher, v_name,
    v_order.subtotal, 0.05, v_fee, false)
  ON CONFLICT (source_order_id) DO NOTHING
  RETURNING id INTO v_fee_id;
END;
$function$;
CREATE OR REPLACE FUNCTION private.record_completed_card_order_financials()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF NEW.payment_method = 'card' AND NEW.payment_status = 'paid' AND NEW.status = 'completed' THEN
    PERFORM private.record_storefront_order_publisher_commission(NEW.id);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER storefront_card_commission_on_confirmation
  AFTER UPDATE OF payment_status, status ON public.storefront_orders
  FOR EACH ROW EXECUTE FUNCTION private.record_completed_card_order_financials();

-- The existing cash confirmation RPC calls the mutable financial function above.
CREATE OR REPLACE FUNCTION storenest_private.confirm_storefront_order_cash_payment(p_order_id uuid)
RETURNS TABLE(confirmed boolean, order_id uuid, payment_status text, updated_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_owner_id uuid;
  v_status text;
  v_payment_method text;
  v_payment_status text;
  v_updated_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.' USING errcode = '42501'; END IF;
  SELECT b.owner_id, o.status, o.payment_method, o.payment_status, o.updated_at
    INTO v_owner_id, v_status, v_payment_method, v_payment_status, v_updated_at
  FROM public.storefront_orders o JOIN public.businesses b ON b.id = o.business_id
  WHERE o.id = p_order_id FOR UPDATE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.' USING errcode = 'P0002'; END IF;
  IF auth.uid() IS DISTINCT FROM v_owner_id THEN RAISE EXCEPTION 'Only the store owner can confirm cash.' USING errcode = '42501'; END IF;
  IF v_payment_method IS DISTINCT FROM 'pay_on_collection' OR v_status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Cash confirmation requires a completed Pay on Collection order.' USING errcode = '22023';
  END IF;
  IF v_payment_status = 'paid' THEN
    RETURN QUERY SELECT true, p_order_id, 'paid'::text, v_updated_at; RETURN;
  END IF;
  IF v_payment_status IS DISTINCT FROM 'unpaid' THEN RAISE EXCEPTION 'Order is not unpaid.' USING errcode = '22023'; END IF;
  UPDATE public.storefront_orders SET payment_status = 'paid', updated_at = pg_catalog.now()
   WHERE id = p_order_id RETURNING updated_at INTO v_updated_at;
  PERFORM private.record_storefront_order_publisher_commission(p_order_id);
  RETURN QUERY SELECT true, p_order_id, 'paid'::text, v_updated_at;
END;
$function$;
REVOKE ALL ON FUNCTION storenest_private.confirm_storefront_order_cash_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION storenest_private.confirm_storefront_order_cash_payment(uuid) TO authenticated;
