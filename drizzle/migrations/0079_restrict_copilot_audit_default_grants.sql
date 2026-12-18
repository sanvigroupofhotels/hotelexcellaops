REVOKE ALL ON public.copilot_interactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.copilot_interactions TO authenticated;
GRANT ALL ON public.copilot_interactions TO service_role;