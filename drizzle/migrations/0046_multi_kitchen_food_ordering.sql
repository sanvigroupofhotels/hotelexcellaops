-- Migration 0044: Multi-Kitchen Food Ordering, Vendor Pricing Gate, Kitchen Role & SAC 996331 Integration

-- 1. Extend app_role enum with 'kitchen' (checked via role::text below to stay single-transaction safe)
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'kitchen';

INSERT INTO public.roles (key, label, description, is_system, sort_order)
VALUES (
  'kitchen',
  'Kitchen',
  'Kitchen Order Ticket queue and assigned third-party/in-house vendor menu management',
  true,
  50
)
ON CONFLICT (key) DO NOTHING;

-- 2. Kitchens table (In-House & Third-Party per property)
CREATE TABLE IF NOT EXISTS public.kitchens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id) ON DELETE CASCADE,
  name text NOT NULL,
  kitchen_type text NOT NULL DEFAULT 'in_house' CHECK (kitchen_type IN ('in_house', 'third_party')),
  whatsapp_phone text NOT NULL DEFAULT '',
  vendor_tax_percent numeric NOT NULL DEFAULT 0 CHECK (vendor_tax_percent >= 0 AND vendor_tax_percent <= 100),
  vendor_tax_included boolean NOT NULL DEFAULT true,
  default_margin_percent numeric NOT NULL DEFAULT 25 CHECK (default_margin_percent >= 0 AND default_margin_percent <= 500),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kitchens_property_idx ON public.kitchens (property_id, active);

-- 3. Bind optional assigned_kitchen_id to profiles + protect via guard trigger
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS assigned_kitchen_id uuid NULL REFERENCES public.kitchens(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.is_kitchen_role()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role::text = 'kitchen'
  );
$$;

CREATE OR REPLACE FUNCTION public.current_assigned_kitchen_id()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT assigned_kitchen_id FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.has_kitchen_access(p_kitchen_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT
    public.is_admin()
    OR (
      public.is_kitchen_role()
      AND (
        public.current_assigned_kitchen_id() IS NULL
        OR public.current_assigned_kitchen_id() = p_kitchen_id
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.guard_profile_assigned_property()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_property_id IS DISTINCT FROM OLD.assigned_property_id
     OR NEW.assigned_kitchen_id IS DISTINCT FROM OLD.assigned_kitchen_id THEN
    IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
       AND NOT public.is_admin() THEN
      RAISE EXCEPTION 'Only Owner or Admin can modify assigned_property_id or assigned_kitchen_id.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 4. Menu Items (supporting CSV import, vendor cost vs guest selling price, and Admin approval gate)
CREATE TABLE IF NOT EXISTS public.menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id) ON DELETE CASCADE,
  kitchen_id uuid NOT NULL REFERENCES public.kitchens(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 1,
  dietary_type text NOT NULL DEFAULT 'General',
  category text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '',
  in_stock boolean NOT NULL DEFAULT true,
  vendor_price numeric NOT NULL DEFAULT 0 CHECK (vendor_price >= 0),
  guest_price numeric NULL CHECK (guest_price IS NULL OR guest_price >= 0),
  pricing_status text NOT NULL DEFAULT 'approved' CHECK (pricing_status IN ('approved', 'pending_review')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS menu_items_property_kitchen_idx ON public.menu_items (property_id, kitchen_id, sort_order, category);

-- Protect Third-Party price gate: non-admins editing vendor_price or adding items automatically
-- push the dish to 'pending_review' so it stays hidden from guests until Admin sets guest_price.
CREATE OR REPLACE FUNCTION public.enforce_menu_item_price_gate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_ktype text;
BEGIN
  SELECT kitchen_type INTO v_ktype FROM public.kitchens WHERE id = NEW.kitchen_id;
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     AND NOT public.is_admin() THEN
    IF NOT public.can_access_frontdesk_data() THEN
      -- Kitchen role cannot set guest_price or self-approve; any new dish or vendor_price change triggers Admin review.
      IF TG_OP = 'INSERT' THEN
        NEW.guest_price := NULL;
        NEW.pricing_status := 'pending_review';
      ELSIF NEW.vendor_price IS DISTINCT FROM OLD.vendor_price THEN
        NEW.guest_price := OLD.guest_price;
        NEW.pricing_status := 'pending_review';
      ELSE
        NEW.guest_price := OLD.guest_price;
        NEW.pricing_status := OLD.pricing_status;
      END IF;
    END IF;
  END IF;
  IF v_ktype = 'in_house' AND NEW.guest_price IS NOT NULL AND NEW.pricing_status IS NULL THEN
    NEW.pricing_status := 'approved';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_menu_item_price_gate ON public.menu_items;
CREATE TRIGGER trg_enforce_menu_item_price_gate
  BEFORE INSERT OR UPDATE ON public.menu_items
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_menu_item_price_gate();

-- 5. Food Orders (Guest master order, folio-billable)
CREATE TABLE IF NOT EXISTS public.food_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id) ON DELETE CASCADE,
  order_reference text NOT NULL UNIQUE,
  booking_id uuid NULL REFERENCES public.bookings(id) ON DELETE SET NULL,
  room_number text NULL,
  guest_name text NOT NULL,
  phone text NOT NULL,
  notes text NULL,
  subtotal numeric NOT NULL DEFAULT 0,
  tax_rate numeric NOT NULL DEFAULT 0.05,
  taxes numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'new',
  folio_posted_at timestamptz NULL,
  folio_charge_id uuid NULL REFERENCES public.booking_charges(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'order_food',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS food_orders_property_created_idx ON public.food_orders (property_id, created_at DESC);

-- 6. Food Order KOTs (Split per kitchen; Kitchen role reads KOTs without accessing guest markups on food_orders)
CREATE TABLE IF NOT EXISTS public.food_order_kots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.food_orders(id) ON DELETE CASCADE,
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id) ON DELETE CASCADE,
  kitchen_id uuid NOT NULL REFERENCES public.kitchens(id) ON DELETE RESTRICT,
  kot_reference text NOT NULL,
  order_reference text NOT NULL,
  room_number text NULL,
  guest_name text NOT NULL,
  order_notes text NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'sent_to_kitchen', 'preparing', 'ready', 'delivered', 'cancelled')),
  vendor_subtotal numeric NOT NULL DEFAULT 0,
  vendor_tax numeric NOT NULL DEFAULT 0,
  vendor_total numeric NOT NULL DEFAULT 0,
  guest_subtotal numeric NOT NULL DEFAULT 0,
  sent_to_kitchen_at timestamptz NULL,
  sent_by_name text NULL,
  ready_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS food_order_kots_property_kitchen_idx ON public.food_order_kots (property_id, kitchen_id, created_at DESC);

-- 7. Food Order Items (Snapshots both vendor_unit_price & guest_unit_price)
CREATE TABLE IF NOT EXISTS public.food_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.food_orders(id) ON DELETE CASCADE,
  kot_id uuid NOT NULL REFERENCES public.food_order_kots(id) ON DELETE CASCADE,
  menu_item_id uuid NULL REFERENCES public.menu_items(id) ON DELETE SET NULL,
  item_name text NOT NULL,
  category text NOT NULL DEFAULT '',
  dietary_type text NOT NULL DEFAULT 'General',
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  vendor_unit_price numeric NOT NULL DEFAULT 0,
  guest_unit_price numeric NOT NULL DEFAULT 0,
  vendor_line_total numeric NOT NULL DEFAULT 0,
  guest_line_total numeric NOT NULL DEFAULT 0,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS food_order_items_kot_idx ON public.food_order_items (kot_id);

-- 8. RLS Policies
ALTER TABLE public.kitchens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_order_kots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_order_items ENABLE ROW LEVEL SECURITY;

-- kitchens
DROP POLICY IF EXISTS "Public read active kitchens" ON public.kitchens;
CREATE POLICY "Public read active kitchens" ON public.kitchens
  FOR SELECT TO anon USING (active = true);

DROP POLICY IF EXISTS "Authenticated read property kitchens" ON public.kitchens;
CREATE POLICY "Authenticated read property kitchens" ON public.kitchens
  FOR SELECT TO authenticated
  USING (
    public.has_property_access(property_id)
    AND (
      public.can_access_frontdesk_data()
      OR public.has_kitchen_access(id)
    )
  );

DROP POLICY IF EXISTS "Frontdesk manage kitchens" ON public.kitchens;
CREATE POLICY "Frontdesk manage kitchens" ON public.kitchens
  FOR ALL TO authenticated
  USING (public.can_access_frontdesk_data() AND public.has_property_access(property_id))
  WITH CHECK (public.can_access_frontdesk_data() AND public.has_property_access(property_id));

-- menu_items
DROP POLICY IF EXISTS "Public read approved in-stock menu items" ON public.menu_items;
CREATE POLICY "Public read approved in-stock menu items" ON public.menu_items
  FOR SELECT TO anon
  USING (
    in_stock = true
    AND pricing_status = 'approved'
    AND guest_price IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.kitchens k WHERE k.id = kitchen_id AND k.active = true)
  );

DROP POLICY IF EXISTS "Frontdesk manage menu items" ON public.menu_items;
CREATE POLICY "Frontdesk manage menu items" ON public.menu_items
  FOR ALL TO authenticated
  USING (public.can_access_frontdesk_data() AND public.has_property_access(property_id))
  WITH CHECK (public.can_access_frontdesk_data() AND public.has_property_access(property_id));

DROP POLICY IF EXISTS "Kitchen manage own menu items" ON public.menu_items;
CREATE POLICY "Kitchen manage own menu items" ON public.menu_items
  FOR ALL TO authenticated
  USING (public.has_property_access(property_id) AND public.has_kitchen_access(kitchen_id))
  WITH CHECK (public.has_property_access(property_id) AND public.has_kitchen_access(kitchen_id));

-- food_orders (strictly front-desk/admin only; kitchen never queries guest order totals)
DROP POLICY IF EXISTS "Frontdesk manage food orders" ON public.food_orders;
CREATE POLICY "Frontdesk manage food orders" ON public.food_orders
  FOR ALL TO authenticated
  USING (public.can_access_frontdesk_data() AND public.has_property_access(property_id))
  WITH CHECK (public.can_access_frontdesk_data() AND public.has_property_access(property_id));

-- food_order_kots
DROP POLICY IF EXISTS "Frontdesk manage food order kots" ON public.food_order_kots;
CREATE POLICY "Frontdesk manage food order kots" ON public.food_order_kots
  FOR ALL TO authenticated
  USING (public.can_access_frontdesk_data() AND public.has_property_access(property_id))
  WITH CHECK (public.can_access_frontdesk_data() AND public.has_property_access(property_id));

DROP POLICY IF EXISTS "Kitchen read and update own kots" ON public.food_order_kots;
CREATE POLICY "Kitchen read and update own kots" ON public.food_order_kots
  FOR SELECT TO authenticated
  USING (public.has_property_access(property_id) AND public.has_kitchen_access(kitchen_id));

DROP POLICY IF EXISTS "Kitchen update own kot status" ON public.food_order_kots;
CREATE POLICY "Kitchen update own kot status" ON public.food_order_kots
  FOR UPDATE TO authenticated
  USING (public.has_property_access(property_id) AND public.has_kitchen_access(kitchen_id))
  WITH CHECK (public.has_property_access(property_id) AND public.has_kitchen_access(kitchen_id));

-- food_order_items
DROP POLICY IF EXISTS "Frontdesk manage food order items" ON public.food_order_items;
CREATE POLICY "Frontdesk manage food order items" ON public.food_order_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.food_order_kots k
      WHERE k.id = kot_id AND public.can_access_frontdesk_data() AND public.has_property_access(k.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.food_order_kots k
      WHERE k.id = kot_id AND public.can_access_frontdesk_data() AND public.has_property_access(k.property_id)
    )
  );

DROP POLICY IF EXISTS "Kitchen read own kot items" ON public.food_order_items;
CREATE POLICY "Kitchen read own kot items" ON public.food_order_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.food_order_kots k
      WHERE k.id = kot_id AND public.has_property_access(k.property_id) AND public.has_kitchen_access(k.kitchen_id)
    )
  );

-- 9. Guard charge_catalog 'Food' against storeroom auto-consume (sync_inventory_for_charge in 0037)
UPDATE public.charge_catalog
SET inventory_item_id = NULL
WHERE lower(label) IN ('food', 'room service', 'room service (sac 996331)');

INSERT INTO public.charge_catalog (property_id, key, label, default_price, taxable, sort_order, active, inventory_item_id, auto_consume_qty, application_mode)
SELECT p.id, 'food', 'Food', 0, true, 10, true, NULL, 1, 'per_booking'
FROM public.properties p
WHERE NOT EXISTS (
  SELECT 1 FROM public.charge_catalog c
  WHERE c.property_id = p.id AND (c.key = 'food' OR lower(c.label) = 'food')
);

-- 10. Seed default In-House kitchen per property if none exist
INSERT INTO public.kitchens (property_id, name, kitchen_type, whatsapp_phone, vendor_tax_percent, vendor_tax_included, default_margin_percent, active)
SELECT p.id, p.name || ' Kitchen', 'in_house', COALESCE(p.phone, ''), 0, true, 0, true
FROM public.properties p
WHERE NOT EXISTS (
  SELECT 1 FROM public.kitchens k WHERE k.property_id = p.id
);

-- 11. Enable Realtime for Kitchen KOT Queue and Food Orders
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.food_order_kots;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.food_orders;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
