-- Migration 0058: Configurable Role-Based & User-Based Payment Mode Restrictions in Master Data

ALTER TABLE public.master_data
  ADD COLUMN IF NOT EXISTS allowed_roles text[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS allowed_user_emails text[] DEFAULT NULL;

-- Ensure canonical payment_method rows exist and have safe default role permissions
WITH seeds(value, label, sort_order, default_roles) AS (
  VALUES
    ('Cash',          'Cash',          10, ARRAY['fo_staff']::text[]),
    ('UPI',           'UPI',           20, ARRAY['fo_staff', 'admin', 'owner']::text[]),
    ('Card',          'Card',          30, ARRAY[]::text[]),
    ('Bank Transfer', 'Bank Transfer', 40, ARRAY[]::text[]),
    ('Hotelzify',     'Hotelzify',     50, ARRAY[]::text[]),
    ('OTA',           'OTA',           60, ARRAY[]::text[])
)
INSERT INTO public.master_data (category, value, label, sort_order, active, allowed_roles)
SELECT 'payment_method', s.value, s.label, s.sort_order, true, s.default_roles
FROM seeds s
WHERE NOT EXISTS (
  SELECT 1 FROM public.master_data m
  WHERE m.category = 'payment_method'
    AND (lower(m.value) = lower(s.value) OR lower(m.label) = lower(s.label))
);

UPDATE public.master_data
SET allowed_roles = ARRAY['fo_staff']::text[]
WHERE category = 'payment_method'
  AND (lower(value) = 'cash' OR lower(label) = 'cash')
  AND allowed_roles IS NULL;

UPDATE public.master_data
SET allowed_roles = ARRAY['fo_staff', 'admin', 'owner']::text[]
WHERE category = 'payment_method'
  AND (lower(value) = 'upi' OR lower(label) = 'upi')
  AND allowed_roles IS NULL;

UPDATE public.master_data
SET allowed_roles = ARRAY[]::text[]
WHERE category = 'payment_method'
  AND lower(value) IN ('card', 'bank transfer', 'hotelzify', 'ota')
  AND allowed_roles IS NULL;
