-- WebEngage Phase 2 — Slice 1:
-- 1. Three-state per-channel marketing consent on customers (NULL = not asked, TRUE = opted in, FALSE = opted out)
-- 2. Shared cross-staff follow-up history for abandoned_enquiry, pre_arrival, and win_back_90d

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS whatsapp_marketing_opt_in boolean,
  ADD COLUMN IF NOT EXISTS email_marketing_opt_in boolean,
  ADD COLUMN IF NOT EXISTS marketing_consent_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS marketing_consent_source text;

CREATE TABLE IF NOT EXISTS public.lifecycle_followup_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('abandoned_enquiry', 'pre_arrival', 'win_back_90d')),
  entity_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'dismissed')),
  acted_by uuid,
  acted_at timestamptz NOT NULL DEFAULT now(),
  note text,
  CONSTRAINT lifecycle_followup_events_prop_stage_key_uniq UNIQUE (property_id, stage, entity_key)
);

CREATE INDEX IF NOT EXISTS lifecycle_followup_events_prop_acted_idx
  ON public.lifecycle_followup_events (property_id, acted_at DESC);

ALTER TABLE public.lifecycle_followup_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.lifecycle_followup_events FROM anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.lifecycle_followup_events TO authenticated;
GRANT ALL ON TABLE public.lifecycle_followup_events TO service_role;

DROP POLICY IF EXISTS lifecycle_followup_events_select_prop ON public.lifecycle_followup_events;
CREATE POLICY lifecycle_followup_events_select_prop
  ON public.lifecycle_followup_events
  FOR SELECT TO authenticated
  USING (public.has_property_access(property_id));

DROP POLICY IF EXISTS lifecycle_followup_events_insert_prop ON public.lifecycle_followup_events;
CREATE POLICY lifecycle_followup_events_insert_prop
  ON public.lifecycle_followup_events
  FOR INSERT TO authenticated
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS lifecycle_followup_events_update_prop ON public.lifecycle_followup_events;
CREATE POLICY lifecycle_followup_events_update_prop
  ON public.lifecycle_followup_events
  FOR UPDATE TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));
