-- Migration 0066: Kitchen Batch 4A — Automatic KOT Status Rollup Trigger,
-- Atomic UPI/Bank Vendor Settlement RPC, Walk-In Direct Payment Tracking,
-- Guest Phone on KOTs & Notification RLS Shield for Kitchen Profiles

-- 1. Schema extensions for delivered_at, walk-in direct tracking, guest_phone on KOTs, and linked finance_expense_id
ALTER TABLE public.food_orders
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS paid_direct boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_mode text NULL,
  ADD COLUMN IF NOT EXISTS cash_tx_id uuid NULL REFERENCES public.cash_transactions(id) ON DELETE SET NULL;

UPDATE public.food_orders
SET
  paid_direct = true,
  payment_mode = COALESCE(
    payment_mode,
    CASE
      WHEN notes ~* 'Paid Direct \(UPI\)' THEN 'UPI'
      WHEN notes ~* 'Paid Direct \(Card\)' THEN 'Card'
      WHEN notes ~* 'Paid Direct \(Cash\)' THEN 'Cash'
      ELSE 'Cash'
    END
  )
WHERE status = 'paid_direct' AND paid_direct = false;

UPDATE public.food_orders
SET delivered_at = COALESCE(delivered_at, updated_at, now())
WHERE status = 'delivered' AND delivered_at IS NULL;

ALTER TABLE public.food_order_kots
  ADD COLUMN IF NOT EXISTS guest_phone text NULL;

UPDATE public.food_order_kots k
SET guest_phone = o.phone
FROM public.food_orders o
WHERE k.order_id = o.id
  AND (k.guest_phone IS NULL OR k.guest_phone = '');

CREATE INDEX IF NOT EXISTS food_order_kots_order_id_idx
  ON public.food_order_kots (order_id);

ALTER TABLE public.kitchen_vendor_settlements
  ADD COLUMN IF NOT EXISTS finance_expense_id uuid NULL REFERENCES public.finance_expenses(id) ON DELETE SET NULL;

-- 2. Automatic PostgreSQL trigger syncing food_orders.status & delivered_at from sibling KOTs
CREATE OR REPLACE FUNCTION public.sync_food_order_status_from_kots()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_order record;
  v_total integer := 0;
  v_non_cancelled integer := 0;
  v_delivered integer := 0;
  v_ready integer := 0;
  v_preparing integer := 0;
  v_sent integer := 0;
  v_next_status text;
  v_next_delivered_at timestamptz;
BEGIN
  v_order_id := COALESCE(NEW.order_id, OLD.order_id);
  IF v_order_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT id, status, paid_direct, delivered_at
  INTO v_order
  FROM public.food_orders
  WHERE id = v_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    COUNT(*)::int,
    COUNT(*) FILTER (WHERE status <> 'cancelled')::int,
    COUNT(*) FILTER (WHERE status = 'delivered')::int,
    COUNT(*) FILTER (WHERE status = 'ready')::int,
    COUNT(*) FILTER (WHERE status = 'preparing')::int,
    COUNT(*) FILTER (WHERE status = 'sent_to_kitchen')::int
  INTO v_total, v_non_cancelled, v_delivered, v_ready, v_preparing, v_sent
  FROM public.food_order_kots
  WHERE order_id = v_order_id;

  IF v_total = 0 THEN
    RETURN NULL;
  END IF;

  v_next_status := v_order.status;
  v_next_delivered_at := v_order.delivered_at;

  IF v_non_cancelled = 0 THEN
    v_next_status := 'cancelled';
  ELSIF v_delivered = v_non_cancelled THEN
    IF v_order.paid_direct OR v_order.status = 'paid_direct' THEN
      v_next_status := 'paid_direct';
    ELSE
      v_next_status := 'delivered';
    END IF;
    v_next_delivered_at := COALESCE(v_order.delivered_at, now());
  ELSIF NOT v_order.paid_direct AND v_order.status NOT IN ('cancelled', 'paid_direct') THEN
    IF (v_delivered + v_ready) = v_non_cancelled AND v_ready > 0 THEN
      v_next_status := 'ready';
    ELSIF v_preparing > 0 AND v_order.status IN ('new', 'sent_to_kitchen') THEN
      v_next_status := 'preparing';
    ELSIF v_preparing > 0 THEN
      v_next_status := 'preparing';
    ELSIF v_sent > 0 AND v_order.status = 'new' THEN
      v_next_status := 'sent_to_kitchen';
    ELSE
      v_next_status := 'new';
    END IF;
  END IF;

  IF v_next_status IS DISTINCT FROM v_order.status
     OR v_next_delivered_at IS DISTINCT FROM v_order.delivered_at THEN
    UPDATE public.food_orders
    SET
      status = v_next_status,
      delivered_at = v_next_delivered_at,
      updated_at = now()
    WHERE id = v_order_id;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_food_order_status_from_kots ON public.food_order_kots;
CREATE TRIGGER trg_sync_food_order_status_from_kots
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.food_order_kots
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_food_order_status_from_kots();

-- 3. Atomic RPC for UPI / Bank Transfer vendor settlement + linked finance_expenses row
--    Solves RLS 42501 for front-desk/reception staff while enforcing can_access_frontdesk_data().
CREATE OR REPLACE FUNCTION public.settle_vendor_with_expense(
  p_property_id text,
  p_kitchen_id uuid,
  p_kot_ids uuid[],
  p_amount_paid numeric,
  p_payment_mode text,
  p_payment_reference text,
  p_staff_id uuid DEFAULT NULL,
  p_staff_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_category_name text DEFAULT 'Kitchen Purchases',
  p_itr_head text DEFAULT 'Kitchen & F&B Purchases',
  p_created_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role text := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_kitchen record;
  v_req_count integer;
  v_locked_count integer := 0;
  v_period_from date;
  v_period_to date;
  v_gross_sales numeric(12,2) := 0;
  v_vendor_payable numeric(12,2) := 0;
  v_vendor_tax_sum numeric(12,2) := 0;
  v_hotel_margin numeric(12,2) := 0;
  v_tax_portion numeric(12,2) := 0;
  v_cgst numeric(12,2) := 0;
  v_sgst numeric(12,2) := 0;
  v_base numeric(12,2) := 0;
  v_amount numeric(12,2);
  v_mode text;
  v_ref text;
  v_actor_name text;
  v_notes text;
  v_desc text;
  v_occurred_date date;
  v_settlement public.kitchen_vendor_settlements%ROWTYPE;
  v_expense_id uuid;
BEGIN
  IF v_jwt_role <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT public.can_access_frontdesk_data() THEN
      RAISE EXCEPTION 'Forbidden: Only Front Desk, Accounts, or Admin can settle vendor payouts.';
    END IF;
    IF NOT public.has_property_access(p_property_id) THEN
      RAISE EXCEPTION 'Forbidden: Property access denied.';
    END IF;
  END IF;

  v_mode := COALESCE(NULLIF(trim(p_payment_mode), ''), 'UPI');
  IF v_mode NOT IN ('UPI', 'Bank Transfer') THEN
    RAISE EXCEPTION 'Invalid payment mode for expense settlement: %. Expected UPI or Bank Transfer.', v_mode;
  END IF;

  v_ref := NULLIF(trim(COALESCE(p_payment_reference, '')), '');
  IF v_ref IS NULL THEN
    RAISE EXCEPTION 'UTR / transaction reference is required for % payouts.', v_mode;
  END IF;

  v_amount := round(COALESCE(p_amount_paid, 0), 2);
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Payout amount must be greater than zero.';
  END IF;

  v_req_count := COALESCE(array_length(p_kot_ids, 1), 0);
  IF v_req_count = 0 THEN
    RAISE EXCEPTION 'No unsettled delivered KOTs selected for payout.';
  END IF;

  SELECT id, property_id, name, vendor_tax_percent
  INTO v_kitchen
  FROM public.kitchens
  WHERE id = p_kitchen_id AND property_id = p_property_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Kitchen not found for property %.', p_property_id;
  END IF;

  -- Lock & validate all candidate KOTs atomically
  PERFORM 1
  FROM public.food_order_kots
  WHERE id = ANY(p_kot_ids)
    AND property_id = p_property_id
    AND kitchen_id = p_kitchen_id
    AND status = 'delivered'
    AND settlement_id IS NULL
  FOR UPDATE;

  SELECT
    COUNT(*)::int,
    MIN(created_at::date),
    MAX(created_at::date),
    round(COALESCE(SUM(guest_subtotal), 0), 2),
    round(COALESCE(SUM(vendor_total), 0), 2),
    round(COALESCE(SUM(vendor_tax), 0), 2)
  INTO v_locked_count, v_period_from, v_period_to, v_gross_sales, v_vendor_payable, v_vendor_tax_sum
  FROM public.food_order_kots
  WHERE id = ANY(p_kot_ids)
    AND property_id = p_property_id
    AND kitchen_id = p_kitchen_id
    AND status = 'delivered'
    AND settlement_id IS NULL;

  IF v_locked_count <> v_req_count THEN
    RAISE EXCEPTION 'Only delivered unsettled KOTs can be settled (% eligible of % requested).', v_locked_count, v_req_count;
  END IF;

  v_hotel_margin := round(v_gross_sales - v_vendor_payable, 2);
  IF v_vendor_payable > 0 THEN
    v_tax_portion := round((v_vendor_tax_sum / v_vendor_payable) * v_amount, 2);
  END IF;
  v_cgst := round(v_tax_portion / 2, 2);
  v_sgst := round(v_tax_portion - v_cgst, 2);
  v_base := round(v_amount - v_tax_portion, 2);

  v_actor_name := COALESCE(NULLIF(trim(COALESCE(p_staff_name, '')), ''), v_mode);
  v_notes := CONCAT_WS(' · ', 'Mode: ' || v_mode, NULLIF(trim(COALESCE(p_notes, '')), ''));
  v_occurred_date := (COALESCE(p_occurred_at, now()) AT TIME ZONE 'Asia/Kolkata')::date;
  v_desc := format(
    '%s payout (%s KOTs%s)',
    v_kitchen.name,
    v_locked_count,
    CASE WHEN v_period_from IS NOT NULL THEN format(' · %s to %s', v_period_from, v_period_to) ELSE '' END
  );

  INSERT INTO public.kitchen_vendor_settlements (
    property_id,
    kitchen_id,
    period_from,
    period_to,
    kot_count,
    gross_guest_sales,
    hotel_margin_earned,
    vendor_payable_amount,
    amount_paid,
    cash_tx_id,
    staff_id,
    staff_name,
    payment_reference,
    notes,
    created_by
  )
  VALUES (
    p_property_id,
    p_kitchen_id,
    v_period_from,
    v_period_to,
    v_locked_count,
    v_gross_sales,
    v_hotel_margin,
    v_vendor_payable,
    v_amount,
    NULL,
    p_staff_id,
    v_actor_name,
    v_ref,
    v_notes,
    COALESCE(p_created_by, auth.uid())
  )
  RETURNING * INTO v_settlement;

  INSERT INTO public.finance_expenses (
    property_id,
    expense_date,
    vendor_name,
    category_name,
    itr_head,
    description,
    invoice_number,
    invoice_date,
    payment_mode,
    supply_type,
    gst_rate_percent,
    base_amount,
    cgst_amount,
    sgst_amount,
    igst_amount,
    total_amount,
    itc_eligible,
    notes,
    created_by,
    updated_by
  )
  VALUES (
    p_property_id,
    v_occurred_date,
    v_kitchen.name,
    COALESCE(NULLIF(trim(COALESCE(p_category_name, '')), ''), 'Kitchen Purchases'),
    COALESCE(NULLIF(trim(COALESCE(p_itr_head, '')), ''), 'Kitchen & F&B Purchases'),
    v_desc,
    v_ref,
    v_occurred_date,
    v_mode,
    'intra',
    CASE WHEN v_tax_portion > 0 THEN COALESCE(v_kitchen.vendor_tax_percent, 0) ELSE 0 END,
    v_base,
    v_cgst,
    v_sgst,
    0,
    v_amount,
    false,
    v_notes,
    COALESCE(p_created_by, auth.uid()),
    COALESCE(p_created_by, auth.uid())
  )
  RETURNING id INTO v_expense_id;

  UPDATE public.kitchen_vendor_settlements
  SET finance_expense_id = v_expense_id
  WHERE id = v_settlement.id
  RETURNING * INTO v_settlement;

  UPDATE public.food_order_kots
  SET settlement_id = v_settlement.id, updated_at = now()
  WHERE id = ANY(p_kot_ids)
    AND settlement_id IS NULL
    AND status = 'delivered';

  RETURN jsonb_build_object(
    'settlement', to_jsonb(v_settlement),
    'finance_expense_id', v_expense_id,
    'cash_tx_id', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_vendor_with_expense(text, uuid, uuid[], numeric, text, text, uuid, text, text, timestamptz, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.settle_vendor_with_expense(text, uuid, uuid[], numeric, text, text, uuid, text, text, timestamptz, text, text, uuid) TO authenticated, service_role;

-- 4. Restrict hotel operational notifications (housekeeping, maintenance, bookings, payments)
--    so kitchen-only logins cannot read or dismiss front-desk/housekeeping/maintenance alerts.
DROP POLICY IF EXISTS "Restrict hotel notifications from kitchen role" ON public.notifications;
CREATE POLICY "Restrict hotel notifications from kitchen role"
  ON public.notifications
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    public.can_access_frontdesk_data()
    OR NOT public.is_kitchen_role()
  )
  WITH CHECK (
    public.can_access_frontdesk_data()
    OR NOT public.is_kitchen_role()
  );
