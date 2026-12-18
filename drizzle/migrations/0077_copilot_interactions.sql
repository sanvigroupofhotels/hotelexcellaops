-- Migration 0077: Super Admin Copilot Audit Trail & Live Log
CREATE TABLE IF NOT EXISTS public.copilot_interactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id TEXT NOT NULL REFERENCES public.properties(id) DEFAULT 'hotel-excella',
  user_id UUID REFERENCES auth.users(id),
  staff_name TEXT NOT NULL,
  staff_role TEXT NOT NULL,
  input_mode TEXT NOT NULL CHECK (input_mode IN ('voice', 'text')),
  raw_prompt TEXT NOT NULL,
  extracted_intent JSONB,
  resulting_booking_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.copilot_interactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "copilot_interactions_super_admin" ON public.copilot_interactions;
CREATE POLICY "copilot_interactions_super_admin" ON public.copilot_interactions
  FOR ALL TO authenticated
  USING (
    public.my_permissions() ? 'super_admin'
    OR (SELECT email FROM auth.users WHERE id = auth.uid()) = 'shobhan.india@gmail.com'
  );

DROP POLICY IF EXISTS "copilot_interactions_staff_insert" ON public.copilot_interactions;
CREATE POLICY "copilot_interactions_staff_insert" ON public.copilot_interactions
  FOR INSERT TO authenticated
  WITH CHECK (true);

CREATE INDEX IF NOT EXISTS idx_copilot_interactions_created_at
  ON public.copilot_interactions (property_id, created_at DESC);
