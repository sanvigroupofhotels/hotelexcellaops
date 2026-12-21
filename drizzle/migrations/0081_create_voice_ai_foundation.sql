CREATE TABLE public.voice_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  name text NOT NULL,
  persona text NOT NULL DEFAULT '',
  provider_key text NOT NULL DEFAULT 'unselected',
  enabled boolean NOT NULL DEFAULT false,
  active_config_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id),
  UNIQUE (id, property_id)
);

CREATE TABLE public.voice_agent_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  languages text[] NOT NULL DEFAULT ARRAY['en-IN','te-IN','hi-IN'],
  fallback_language text NOT NULL DEFAULT 'en-IN',
  voice text NOT NULL DEFAULT '',
  greeting text NOT NULL DEFAULT '',
  prompt_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled_tools text[] NOT NULL DEFAULT '{}',
  booking_enabled boolean NOT NULL DEFAULT false,
  outbound_enabled boolean NOT NULL DEFAULT false,
  max_call_seconds integer NOT NULL DEFAULT 900 CHECK (max_call_seconds BETWEEN 60 AND 3600),
  recording_enabled boolean NOT NULL DEFAULT false,
  disclosure_text text NOT NULL DEFAULT '',
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, version),
  UNIQUE (id, property_id),
  FOREIGN KEY (agent_id, property_id) REFERENCES public.voice_agents(id, property_id) ON DELETE CASCADE
);

ALTER TABLE public.voice_agents
  ADD CONSTRAINT voice_agents_active_config_fk
  FOREIGN KEY (active_config_id, property_id)
  REFERENCES public.voice_agent_configs(id, property_id) ON DELETE RESTRICT;

CREATE TABLE public.voice_phone_numbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  agent_id uuid NOT NULL,
  did_e164 text NOT NULL CHECK (did_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  provider_key text NOT NULL,
  provider_number_ref text,
  active boolean NOT NULL DEFAULT false,
  routing_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (did_e164),
  UNIQUE (id, property_id),
  FOREIGN KEY (agent_id, property_id) REFERENCES public.voice_agents(id, property_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX voice_phone_numbers_one_active_per_property_idx
  ON public.voice_phone_numbers(property_id) WHERE active;
CREATE INDEX voice_phone_numbers_agent_idx ON public.voice_phone_numbers(agent_id);
CREATE INDEX voice_phone_numbers_provider_ref_idx ON public.voice_phone_numbers(provider_key, provider_number_ref);

CREATE TABLE public.voice_transfer_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  label text NOT NULL,
  destination_e164 text NOT NULL CHECK (destination_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  priority integer NOT NULL DEFAULT 1,
  business_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  is_fallback boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, property_id)
);
CREATE INDEX voice_transfer_contacts_property_priority_idx ON public.voice_transfer_contacts(property_id, priority, active);

CREATE TABLE public.voice_knowledge_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  source_type text NOT NULL,
  source_ref text,
  title text NOT NULL,
  content text NOT NULL DEFAULT '',
  language text NOT NULL DEFAULT 'en-IN',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','verified','disabled')),
  content_hash text,
  verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX voice_knowledge_sources_property_status_idx ON public.voice_knowledge_sources(property_id, status, language);
CREATE INDEX voice_knowledge_sources_verified_by_idx ON public.voice_knowledge_sources(verified_by);

CREATE TABLE public.voice_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  agent_id uuid NOT NULL,
  config_id uuid NOT NULL,
  number_id uuid NOT NULL,
  provider_key text NOT NULL,
  provider_call_id text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  status text NOT NULL,
  caller_masked text,
  detected_language text,
  resolution text,
  summary text,
  error_code text,
  started_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  duration_seconds integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_key, provider_call_id),
  UNIQUE (id, property_id),
  FOREIGN KEY (agent_id, property_id) REFERENCES public.voice_agents(id, property_id) ON DELETE RESTRICT,
  FOREIGN KEY (config_id, property_id) REFERENCES public.voice_agent_configs(id, property_id) ON DELETE RESTRICT,
  FOREIGN KEY (number_id, property_id) REFERENCES public.voice_phone_numbers(id, property_id) ON DELETE RESTRICT
);
CREATE INDEX voice_calls_property_started_idx ON public.voice_calls(property_id, started_at DESC);
CREATE INDEX voice_calls_agent_idx ON public.voice_calls(agent_id);
CREATE INDEX voice_calls_config_idx ON public.voice_calls(config_id);
CREATE INDEX voice_calls_number_idx ON public.voice_calls(number_id);

CREATE TABLE public.voice_call_private (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  caller_e164 text,
  callee_e164 text,
  provider_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id),
  FOREIGN KEY (call_id, property_id) REFERENCES public.voice_calls(id, property_id) ON DELETE CASCADE
);
CREATE INDEX voice_call_private_property_idx ON public.voice_call_private(property_id);

CREATE TABLE public.voice_call_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  transcript text,
  recording_path text,
  disclosure_state text NOT NULL DEFAULT 'not_recorded',
  consent_state text NOT NULL DEFAULT 'not_recorded',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id),
  FOREIGN KEY (call_id, property_id) REFERENCES public.voice_calls(id, property_id) ON DELETE CASCADE
);
CREATE INDEX voice_call_artifacts_property_idx ON public.voice_call_artifacts(property_id);
CREATE INDEX voice_call_artifacts_expiry_idx ON public.voice_call_artifacts(expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE public.voice_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  action_type text NOT NULL,
  entity_type text,
  entity_id uuid,
  idempotency_key text NOT NULL,
  request_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, action_type, idempotency_key),
  FOREIGN KEY (call_id, property_id) REFERENCES public.voice_calls(id, property_id) ON DELETE RESTRICT
);
CREATE INDEX voice_actions_property_created_idx ON public.voice_actions(property_id, created_at DESC);
CREATE INDEX voice_actions_entity_idx ON public.voice_actions(entity_type, entity_id);

CREATE TABLE public.voice_transfer_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  contact_id uuid,
  status text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (call_id, property_id) REFERENCES public.voice_calls(id, property_id) ON DELETE RESTRICT,
  FOREIGN KEY (contact_id, property_id) REFERENCES public.voice_transfer_contacts(id, property_id) ON DELETE RESTRICT
);
CREATE INDEX voice_transfer_logs_call_idx ON public.voice_transfer_logs(call_id, started_at);
CREATE INDEX voice_transfer_logs_property_idx ON public.voice_transfer_logs(property_id, started_at DESC);
CREATE INDEX voice_transfer_logs_contact_idx ON public.voice_transfer_logs(contact_id);

CREATE TABLE public.voice_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  provider_key text NOT NULL,
  meter_type text NOT NULL,
  quantity numeric NOT NULL DEFAULT 0,
  unit text NOT NULL,
  unit_cost numeric,
  total_cost numeric,
  currency text NOT NULL DEFAULT 'INR',
  rate_card_version text NOT NULL DEFAULT 'unpriced',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, provider_key, meter_type, rate_card_version),
  FOREIGN KEY (call_id, property_id) REFERENCES public.voice_calls(id, property_id) ON DELETE RESTRICT
);
CREATE INDEX voice_usage_property_created_idx ON public.voice_usage(property_id, created_at DESC);

CREATE TABLE public.voice_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_key text NOT NULL,
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  property_id text REFERENCES public.properties(id) ON DELETE RESTRICT,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_at timestamptz,
  processing_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_key, provider_event_id)
);
CREATE INDEX voice_webhook_events_property_created_idx ON public.voice_webhook_events(property_id, created_at DESC);
CREATE INDEX voice_webhook_events_processed_idx ON public.voice_webhook_events(processed_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.voice_agents, public.voice_agent_configs, public.voice_phone_numbers, public.voice_transfer_contacts, public.voice_knowledge_sources TO authenticated;
GRANT SELECT ON public.voice_calls, public.voice_call_private, public.voice_call_artifacts, public.voice_actions, public.voice_transfer_logs, public.voice_usage, public.voice_webhook_events TO authenticated;
GRANT ALL ON public.voice_agents, public.voice_agent_configs, public.voice_phone_numbers, public.voice_transfer_contacts, public.voice_knowledge_sources, public.voice_calls, public.voice_call_private, public.voice_call_artifacts, public.voice_actions, public.voice_transfer_logs, public.voice_usage, public.voice_webhook_events TO service_role;

ALTER TABLE public.voice_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_agent_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_phone_numbers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_transfer_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_knowledge_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_call_private ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_call_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_transfer_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_webhook_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY voice_agents_admin_select ON public.voice_agents FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_agents_admin_write ON public.voice_agents FOR ALL TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_agent_configs_admin_select ON public.voice_agent_configs FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_agent_configs_admin_write ON public.voice_agent_configs FOR ALL TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_phone_numbers_admin_select ON public.voice_phone_numbers FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_phone_numbers_admin_write ON public.voice_phone_numbers FOR ALL TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_transfer_contacts_admin_select ON public.voice_transfer_contacts FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_transfer_contacts_admin_write ON public.voice_transfer_contacts FOR ALL TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_knowledge_admin_select ON public.voice_knowledge_sources FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_knowledge_admin_write ON public.voice_knowledge_sources FOR ALL TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

CREATE POLICY voice_calls_authorized_select ON public.voice_calls FOR SELECT TO authenticated USING (
  (SELECT public.is_admin())
  OR (property_id = (SELECT public.current_assigned_property_id()) AND 'voice_ai.calls.view' IN (SELECT public.my_permissions()))
);
CREATE POLICY voice_call_private_admin_select ON public.voice_call_private FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_call_artifacts_authorized_select ON public.voice_call_artifacts FOR SELECT TO authenticated USING (
  (SELECT public.is_admin())
  OR (property_id = (SELECT public.current_assigned_property_id()) AND 'voice_ai.artifacts.view' IN (SELECT public.my_permissions()))
);
CREATE POLICY voice_actions_authorized_select ON public.voice_actions FOR SELECT TO authenticated USING (
  (SELECT public.is_admin())
  OR (property_id = (SELECT public.current_assigned_property_id()) AND 'voice_ai.calls.view' IN (SELECT public.my_permissions()))
);
CREATE POLICY voice_transfer_logs_authorized_select ON public.voice_transfer_logs FOR SELECT TO authenticated USING (
  (SELECT public.is_admin())
  OR (property_id = (SELECT public.current_assigned_property_id()) AND 'voice_ai.calls.view' IN (SELECT public.my_permissions()))
);
CREATE POLICY voice_usage_admin_select ON public.voice_usage FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY voice_webhook_events_admin_select ON public.voice_webhook_events FOR SELECT TO authenticated USING ((SELECT public.is_admin()));

INSERT INTO public.permissions (module, key, label, description, sort_order) VALUES
  ('operations','voice_ai.manage','Manage Voice AI','Configure property agents, numbers, knowledge, routing, and fallback rules.',130),
  ('operations','voice_ai.calls.view','View Voice Calls','View authorized property call history and action timelines.',131),
  ('operations','voice_ai.artifacts.view','View Voice Recordings and Transcripts','View sensitive call recordings and transcripts where lawful.',132),
  ('operations','voice_ai.outbound.manage','Manage Outbound Voice','Configure and initiate approved outbound voice workflows.',133)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_key, permission_key) VALUES
  ('admin','voice_ai.manage'),
  ('admin','voice_ai.calls.view'),
  ('admin','voice_ai.artifacts.view'),
  ('admin','voice_ai.outbound.manage'),
  ('fo_staff','voice_ai.calls.view')
ON CONFLICT DO NOTHING;

CREATE INDEX voice_agents_active_config_idx ON public.voice_agents(active_config_id);
CREATE INDEX voice_agent_configs_property_idx ON public.voice_agent_configs(property_id);
CREATE INDEX voice_agent_configs_created_by_idx ON public.voice_agent_configs(created_by);