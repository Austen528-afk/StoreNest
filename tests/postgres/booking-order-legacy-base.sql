CREATE TABLE public.storefront_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
 customer_name text NOT NULL DEFAULT 'Synthetic Customer',
 contact_phone text NOT NULL DEFAULT '+27000000000',
 contact_email text,
 tracking_token text NOT NULL DEFAULT gen_random_uuid()::text,
 payment_method text NOT NULL DEFAULT 'pay_on_collection' CHECK (payment_method IN ('pay_on_collection','card')),
 payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','pending','paid','failed','refunded')),
 status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','preparing','prepared','ready','completed','cancelled')),
 items jsonb NOT NULL DEFAULT '[]'::jsonb,
 subtotal numeric(12,2) NOT NULL DEFAULT 0 CHECK (subtotal>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.storefront_orders ENABLE ROW LEVEL SECURITY;

-- Legacy owner account profile predates checked-in migrations.
CREATE TABLE public.business_owner_profiles (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id),
 full_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
