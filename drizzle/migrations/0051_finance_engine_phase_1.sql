-- Migration 0051: Finance Engine Phase 1
-- Adds per-property PAN & GST filing metadata, vendor/catalog/charge tax fields,
-- ITR head mappings on expense_types, unified finance_expenses ledger,
-- gst_filing_periods monthly lock/snapshot table, finance-attachments bucket,
-- and finance.view / finance.manage permissions.

-- ============================================================================
-- 1. Per-Property PAN & GST Configuration (public.properties)
-- ============================================================================
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS pan text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS state_code text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS gst_filing_frequency text NOT NULL DEFAULT 'monthly'
    CHECK (gst_filing_frequency IN ('monthly', 'qrmp')),
  ADD COLUMN IF NOT EXISTS gst_recognition_basis text NOT NULL DEFAULT 'checkout'
    CHECK (gst_recognition_basis IN ('checkout', 'checkin', 'payment'));

-- Safely derive 2-digit GST state_code from existing GSTIN when unset
UPDATE public.properties
SET state_code = substring(upper(trim(gstin)) from 1 for 2)
WHERE state_code IS NULL
  AND gstin IS NOT NULL
  AND upper(trim(gstin)) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';

-- ============================================================================
-- 2. Vendor Tax Identity (public.vendors)
-- ============================================================================
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS gstin text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS pan text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS state_code text DEFAULT NULL;

-- ============================================================================
-- 3. Charge Catalog & Booking Charges GST Metadata
-- ============================================================================
ALTER TABLE public.charge_catalog
  ADD COLUMN IF NOT EXISTS sac_code text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS gst_rate_percent numeric(5,2) NOT NULL DEFAULT 0
    CHECK (gst_rate_percent >= 0 AND gst_rate_percent <= 100),
  ADD COLUMN IF NOT EXISTS tax_inclusive boolean NOT NULL DEFAULT false;

UPDATE public.charge_catalog
SET
  sac_code = COALESCE(sac_code, '996331'),
  gst_rate_percent = CASE WHEN gst_rate_percent = 0 AND taxable = true THEN 5 ELSE gst_rate_percent END
WHERE sac_code IS NULL
  AND (key = 'food' OR lower(label) IN ('food', 'room service', 'room service (sac 996331)'));

ALTER TABLE public.booking_charges
  ADD COLUMN IF NOT EXISTS sac_code text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS tax_rate numeric(6,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS taxable_amount numeric(12,2) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS tax_amount numeric(12,2) NOT NULL DEFAULT 0;

-- ============================================================================
-- 4. Expense Types ITR & GST Defaults (public.expense_types)
-- ============================================================================
ALTER TABLE public.expense_types
  ADD COLUMN IF NOT EXISTS itr_head text NOT NULL DEFAULT 'Other Operating Expense',
  ADD COLUMN IF NOT EXISTS default_gst_rate numeric(5,2) NOT NULL DEFAULT 0
    CHECK (default_gst_rate >= 0 AND default_gst_rate <= 100),
  ADD COLUMN IF NOT EXISTS default_itc_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_capex_default boolean NOT NULL DEFAULT false;

-- ============================================================================
-- 5. Unified Expense & Purchase Bill Ledger (public.finance_expenses)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.finance_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id),
  expense_date date NOT NULL,
  vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE SET NULL,
  vendor_name text NULL,
  vendor_gstin text NULL,
  vendor_state_code text NULL,
  expense_type_id uuid NULL REFERENCES public.expense_types(id) ON DELETE SET NULL,
  category_name text NOT NULL DEFAULT 'General Expense',
  itr_head text NOT NULL DEFAULT 'Other Operating Expense',
  description text NULL,
  invoice_number text NULL,
  invoice_date date NULL,
  payment_mode text NOT NULL DEFAULT 'Bank Transfer'
    CHECK (payment_mode IN ('Cash', 'Bank Transfer', 'UPI', 'Card', 'OTA Deduction', 'Other')),
  supply_type text NOT NULL DEFAULT 'intra'
    CHECK (supply_type IN ('intra', 'inter')),
  gst_rate_percent numeric(5,2) NOT NULL DEFAULT 0
    CHECK (gst_rate_percent >= 0 AND gst_rate_percent <= 100),
  base_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (base_amount >= 0),
  cgst_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (cgst_amount >= 0),
  sgst_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (sgst_amount >= 0),
  igst_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (igst_amount >= 0),
  total_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  itc_eligible boolean NOT NULL DEFAULT false,
  is_rcm boolean NOT NULL DEFAULT false,
  is_capex boolean NOT NULL DEFAULT false,
  tds_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (tds_amount >= 0),
  source_cash_tx_id uuid NULL UNIQUE REFERENCES public.cash_transactions(id) ON DELETE SET NULL,
  attachment_path text NULL,
  notes text NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS finance_expenses_property_date_idx
  ON public.finance_expenses (property_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS finance_expenses_property_itr_idx
  ON public.finance_expenses (property_id, itr_head);
CREATE INDEX IF NOT EXISTS finance_expenses_vendor_idx
  ON public.finance_expenses (vendor_id) WHERE vendor_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.finance_expenses TO authenticated;
GRANT ALL ON public.finance_expenses TO service_role;

ALTER TABLE public.finance_expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "finance_expenses_admin_select" ON public.finance_expenses;
CREATE POLICY "finance_expenses_admin_select"
  ON public.finance_expenses FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "finance_expenses_admin_insert" ON public.finance_expenses;
CREATE POLICY "finance_expenses_admin_insert"
  ON public.finance_expenses FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "finance_expenses_admin_update" ON public.finance_expenses;
CREATE POLICY "finance_expenses_admin_update"
  ON public.finance_expenses FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "finance_expenses_admin_delete" ON public.finance_expenses;
CREATE POLICY "finance_expenses_admin_delete"
  ON public.finance_expenses FOR DELETE TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Restrict finance_expenses to assigned property" ON public.finance_expenses;
CREATE POLICY "Restrict finance_expenses to assigned property"
  ON public.finance_expenses AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP TRIGGER IF EXISTS finance_expenses_set_updated_at ON public.finance_expenses;
CREATE TRIGGER finance_expenses_set_updated_at
  BEFORE UPDATE ON public.finance_expenses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 6. Monthly GST Filing Periods & Snapshots (public.gst_filing_periods)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.gst_filing_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id),
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  gstin text NULL,
  recognition_basis text NOT NULL DEFAULT 'checkout'
    CHECK (recognition_basis IN ('checkout', 'checkin', 'payment')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'reviewed', 'filed')),
  itc_reversal numeric(12,2) NOT NULL DEFAULT 0,
  rcm_tax numeric(12,2) NOT NULL DEFAULT 0,
  gstr2b_adjustment numeric(12,2) NOT NULL DEFAULT 0,
  ota_tcs_credit numeric(12,2) NOT NULL DEFAULT 0,
  arn_number text NULL,
  filed_at timestamptz NULL,
  filed_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  snapshot jsonb NULL,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, period_month)
);

CREATE INDEX IF NOT EXISTS gst_filing_periods_property_month_idx
  ON public.gst_filing_periods (property_id, period_month DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.gst_filing_periods TO authenticated;
GRANT ALL ON public.gst_filing_periods TO service_role;

ALTER TABLE public.gst_filing_periods ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "gst_filing_periods_admin_select" ON public.gst_filing_periods;
CREATE POLICY "gst_filing_periods_admin_select"
  ON public.gst_filing_periods FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "gst_filing_periods_admin_insert" ON public.gst_filing_periods;
CREATE POLICY "gst_filing_periods_admin_insert"
  ON public.gst_filing_periods FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "gst_filing_periods_admin_update" ON public.gst_filing_periods;
CREATE POLICY "gst_filing_periods_admin_update"
  ON public.gst_filing_periods FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "gst_filing_periods_admin_delete" ON public.gst_filing_periods;
CREATE POLICY "gst_filing_periods_admin_delete"
  ON public.gst_filing_periods FOR DELETE TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Restrict gst_filing_periods to assigned property" ON public.gst_filing_periods;
CREATE POLICY "Restrict gst_filing_periods to assigned property"
  ON public.gst_filing_periods AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP TRIGGER IF EXISTS gst_filing_periods_set_updated_at ON public.gst_filing_periods;
CREATE TRIGGER gst_filing_periods_set_updated_at
  BEFORE UPDATE ON public.gst_filing_periods
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 7. Private Storage Bucket for Purchase Bills & Tax Invoices
-- ============================================================================
-- INSERT INTO storage.buckets (id, name, public)
-- VALUES ('finance-attachments', 'finance-attachments', false)
-- ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Finance attachments admin select" ON storage.objects;
CREATE POLICY "Finance attachments admin select"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'finance-attachments' AND public.is_admin());

DROP POLICY IF EXISTS "Finance attachments admin insert" ON storage.objects;
CREATE POLICY "Finance attachments admin insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'finance-attachments' AND public.is_admin());

DROP POLICY IF EXISTS "Finance attachments admin update" ON storage.objects;
CREATE POLICY "Finance attachments admin update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'finance-attachments' AND public.is_admin())
  WITH CHECK (bucket_id = 'finance-attachments' AND public.is_admin());

DROP POLICY IF EXISTS "Finance attachments admin delete" ON storage.objects;
CREATE POLICY "Finance attachments admin delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'finance-attachments' AND public.is_admin());

-- ============================================================================
-- 8. Finance Engine Permissions
-- ============================================================================
INSERT INTO public.permissions (module, key, label, description, sort_order) VALUES
  ('Finance', 'finance.view',   'View Finance Engine', 'Access Finance Overview, Monthly GST Filing, Expenses, and ITR/P&L summaries.', 960),
  ('Finance', 'finance.manage', 'Manage Finance & GST', 'Record finance bills/expenses, reconcile ITC, and lock monthly GST filing periods.', 961)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT r, p FROM (VALUES
  ('owner', 'finance.view'),
  ('admin', 'finance.view'),
  ('owner', 'finance.manage'),
  ('admin', 'finance.manage')
) AS t(r, p)
ON CONFLICT DO NOTHING;
