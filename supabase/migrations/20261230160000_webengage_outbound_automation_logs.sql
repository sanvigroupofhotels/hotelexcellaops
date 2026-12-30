-- WebEngage Phase 2 Slice 3 (Automated Emails) & Phase 3 (WhatsApp Business API):
-- Idempotency and delivery audit log for automated outbound lifecycle messages.
-- Writes occur strictly from trusted server-side workers (service_role); staff have read-only property-scoped access.

CREATE TABLE IF NOT EXISTS public.outbound_automation_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp_api')),
  stage text NOT NULL CHECK (stage IN ('abandoned_enquiry', 'pre_arrival', 'post_stay_review', 'win_back_90d')),
  entity_key text NOT NULL,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  recipient text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  provider text,
  provider_message_id text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT outbound_automation_logs_idempotency_uniq UNIQUE (property_id, channel, stage, entity_key)
);

CREATE INDEX IF NOT EXISTS outbound_automation_logs_prop_created_idx
  ON public.outbound_automation_logs (property_id, created_at DESC);

ALTER TABLE public.outbound_automation_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.outbound_automation_logs FROM anon;
GRANT SELECT ON TABLE public.outbound_automation_logs TO authenticated;
GRANT ALL ON TABLE public.outbound_automation_logs TO service_role;

DROP POLICY IF EXISTS outbound_automation_logs_select_prop ON public.outbound_automation_logs;
CREATE POLICY outbound_automation_logs_select_prop
  ON public.outbound_automation_logs
  FOR SELECT TO authenticated
  USING (public.has_property_access(property_id));
