CREATE TABLE IF NOT EXISTS public.post_stay_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  booking_reference text NOT NULL,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'Pending Approval'
    CHECK (status IN ('Pending Approval', 'Approved', 'Dismissed', 'Sent')),
  message_text text NOT NULL,
  approved_by uuid,
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_stay_followups_property_booking_uniq UNIQUE (property_id, booking_id)
);

CREATE INDEX IF NOT EXISTS post_stay_followups_customer_prop_idx
  ON public.post_stay_followups (customer_id, property_id, created_at DESC);

ALTER TABLE public.post_stay_followups ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.post_stay_followups FROM anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.post_stay_followups TO authenticated;
GRANT ALL ON TABLE public.post_stay_followups TO service_role;

DROP POLICY IF EXISTS post_stay_followups_select_prop ON public.post_stay_followups;
CREATE POLICY post_stay_followups_select_prop
  ON public.post_stay_followups
  FOR SELECT TO authenticated
  USING (public.has_property_access(property_id));

DROP POLICY IF EXISTS post_stay_followups_insert_prop ON public.post_stay_followups;
CREATE POLICY post_stay_followups_insert_prop
  ON public.post_stay_followups
  FOR INSERT TO authenticated
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS post_stay_followups_update_prop ON public.post_stay_followups;
CREATE POLICY post_stay_followups_update_prop
  ON public.post_stay_followups
  FOR UPDATE TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));
