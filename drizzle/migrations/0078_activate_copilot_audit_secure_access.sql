CREATE TABLE public.copilot_interactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 property_id text NOT NULL REFERENCES public.properties(id) DEFAULT 'hotel-excella',
 user_id uuid,
 staff_name text NOT NULL,
 staff_role text NOT NULL,
 input_mode text NOT NULL CHECK (input_mode IN ('voice','text')),
 raw_prompt text NOT NULL,
 extracted_intent jsonb,
 resulting_booking_reference text,
 created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.copilot_interactions TO authenticated;
GRANT ALL ON public.copilot_interactions TO service_role;
ALTER TABLE public.copilot_interactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY copilot_audit_admin_read ON public.copilot_interactions FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE INDEX idx_copilot_interactions_created_at ON public.copilot_interactions(property_id,created_at DESC);
CREATE INDEX copilot_interactions_user_created_idx ON public.copilot_interactions(user_id,created_at DESC);
COMMENT ON TABLE public.copilot_interactions IS 'Staff Copilot audit: protected-role reads; authenticated server-only writes.';