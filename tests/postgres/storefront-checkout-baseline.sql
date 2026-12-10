-- Small synthetic schema for testing the real storefront order preparation
-- function without connecting to StoreNest or Supabase.
-- gen_random_uuid() is built into supported PostgreSQL versions.

CREATE TABLE public.businesses (
  id uuid PRIMARY KEY,
  is_published boolean NOT NULL DEFAULT true
);

CREATE TABLE public.business_items (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  item_type text NOT NULL DEFAULT 'product',
  name text NOT NULL,
  price numeric NOT NULL DEFAULT 0,
  image_url text,
  media_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  fashion_color_sets jsonb NOT NULL DEFAULT '[]'::jsonb,
  customization_options jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_available boolean NOT NULL DEFAULT true
);

CREATE TABLE public.storefront_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_name text NOT NULL DEFAULT 'Synthetic Customer',
  contact_phone text NOT NULL DEFAULT '+27000000000',
  contact_email text,
  tracking_token text NOT NULL DEFAULT gen_random_uuid()::text,
  payment_method text NOT NULL CHECK (payment_method IN ('pay_on_collection', 'card')),
  payment_status text NOT NULL DEFAULT 'unpaid',
  status text NOT NULL DEFAULT 'new',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
