-- Migration 0052: Phase 2 Kitchen Food Ordering — Vendor Settlements, Guest Notification Tracking & Website Order Idempotency

-- 1. Third-Party Kitchen Vendor Settlements Ledger (Front Desk / Accounts / Admin only)
CREATE TABLE IF NOT EXISTS public.kitchen_vendor_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id) ON DELETE CASCADE,
  kitchen_id uuid NOT NULL REFERENCES public.kitchens(id) ON DELETE RESTRICT,
  period_from date NULL,
  period_to date NULL,
  kot_count integer NOT NULL DEFAULT 0,
  gross_guest_sales numeric(12, 2) NOT NULL DEFAULT 0,
  hotel_margin_earned numeric(12, 2) NOT NULL DEFAULT 0,
  vendor_payable_amount numeric(12, 2) NOT NULL DEFAULT 0,
  amount_paid numeric(12, 2) NOT NULL,
  cash_tx_id uuid NULL REFERENCES public.cash_transactions(id) ON DELETE SET NULL,
  staff_id uuid NULL REFERENCES public.staff(id) ON DELETE SET NULL,
  staff_name text NULL,
  payment_reference text NULL,
  notes text NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kitchen_vendor_settlements_prop_kitchen_idx
  ON public.kitchen_vendor_settlements (property_id, kitchen_id, created_at DESC);

-- 2. Link KOTs to settlements (prevents double payout) + guest WhatsApp notification timestamps
ALTER TABLE public.food_order_kots
  ADD COLUMN IF NOT EXISTS settlement_id uuid NULL REFERENCES public.kitchen_vendor_settlements(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS guest_notified_preparing_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS guest_notified_ready_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS food_order_kots_unsettled_idx
  ON public.food_order_kots (property_id, kitchen_id)
  WHERE settlement_id IS NULL;

-- 3. Optional external website idempotency key on food_orders
ALTER TABLE public.food_orders
  ADD COLUMN IF NOT EXISTS external_order_id text NULL;

CREATE UNIQUE INDEX IF NOT EXISTS food_orders_external_order_uidx
  ON public.food_orders (property_id, external_order_id)
  WHERE external_order_id IS NOT NULL;

-- 4. RLS & Strict Front-Desk / Accounts Isolation for Vendor Settlements (never visible to kitchen logins)
ALTER TABLE public.kitchen_vendor_settlements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kitchen_vendor_settlements_frontdesk_select ON public.kitchen_vendor_settlements;
CREATE POLICY kitchen_vendor_settlements_frontdesk_select ON public.kitchen_vendor_settlements
  FOR SELECT TO authenticated
  USING (public.can_access_frontdesk_data() AND public.has_property_access(property_id));

DROP POLICY IF EXISTS kitchen_vendor_settlements_admin_write ON public.kitchen_vendor_settlements;
CREATE POLICY kitchen_vendor_settlements_admin_write ON public.kitchen_vendor_settlements
  FOR ALL TO authenticated
  USING (public.can_access_frontdesk_data() AND public.has_property_access(property_id))
  WITH CHECK (public.can_access_frontdesk_data() AND public.has_property_access(property_id));

-- 5. Explicit Table & Function Grants (aligned with migration 0048)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_vendor_settlements TO authenticated;
GRANT ALL ON public.kitchen_vendor_settlements TO service_role;

-- 6. Seed default Cashbook Expense Type "Kitchen Vendor Payout" for existing users who have expense types
INSERT INTO public.expense_types (user_id, name, active)
SELECT DISTINCT et.user_id, 'Kitchen Vendor Payout', true
FROM public.expense_types et
WHERE NOT EXISTS (
  SELECT 1 FROM public.expense_types ex
  WHERE ex.user_id = et.user_id AND lower(ex.name) = lower('Kitchen Vendor Payout')
);
