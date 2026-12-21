CREATE INDEX voice_agent_configs_agent_property_idx ON public.voice_agent_configs(agent_id, property_id);
CREATE INDEX voice_agents_active_config_property_idx ON public.voice_agents(active_config_id, property_id);
CREATE INDEX voice_phone_numbers_agent_property_idx ON public.voice_phone_numbers(agent_id, property_id);
CREATE INDEX voice_phone_numbers_property_idx ON public.voice_phone_numbers(property_id);
CREATE INDEX voice_calls_agent_property_idx ON public.voice_calls(agent_id, property_id);
CREATE INDEX voice_calls_config_property_idx ON public.voice_calls(config_id, property_id);
CREATE INDEX voice_calls_number_property_idx ON public.voice_calls(number_id, property_id);
CREATE INDEX voice_call_private_call_property_idx ON public.voice_call_private(call_id, property_id);
CREATE INDEX voice_call_artifacts_call_property_idx ON public.voice_call_artifacts(call_id, property_id);
CREATE INDEX voice_actions_call_property_idx ON public.voice_actions(call_id, property_id);
CREATE INDEX voice_transfer_logs_call_property_idx ON public.voice_transfer_logs(call_id, property_id);
CREATE INDEX voice_transfer_logs_contact_property_idx ON public.voice_transfer_logs(contact_id, property_id);
CREATE INDEX voice_usage_call_property_idx ON public.voice_usage(call_id, property_id);

DROP POLICY voice_agents_admin_write ON public.voice_agents;
CREATE POLICY voice_agents_admin_insert ON public.voice_agents FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_agents_admin_update ON public.voice_agents FOR UPDATE TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_agents_admin_delete ON public.voice_agents FOR DELETE TO authenticated USING ((SELECT public.is_admin()));

DROP POLICY voice_agent_configs_admin_write ON public.voice_agent_configs;
CREATE POLICY voice_agent_configs_admin_insert ON public.voice_agent_configs FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_agent_configs_admin_update ON public.voice_agent_configs FOR UPDATE TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_agent_configs_admin_delete ON public.voice_agent_configs FOR DELETE TO authenticated USING ((SELECT public.is_admin()));

DROP POLICY voice_phone_numbers_admin_write ON public.voice_phone_numbers;
CREATE POLICY voice_phone_numbers_admin_insert ON public.voice_phone_numbers FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_phone_numbers_admin_update ON public.voice_phone_numbers FOR UPDATE TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_phone_numbers_admin_delete ON public.voice_phone_numbers FOR DELETE TO authenticated USING ((SELECT public.is_admin()));

DROP POLICY voice_transfer_contacts_admin_write ON public.voice_transfer_contacts;
CREATE POLICY voice_transfer_contacts_admin_insert ON public.voice_transfer_contacts FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_transfer_contacts_admin_update ON public.voice_transfer_contacts FOR UPDATE TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_transfer_contacts_admin_delete ON public.voice_transfer_contacts FOR DELETE TO authenticated USING ((SELECT public.is_admin()));

DROP POLICY voice_knowledge_admin_write ON public.voice_knowledge_sources;
CREATE POLICY voice_knowledge_admin_insert ON public.voice_knowledge_sources FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_knowledge_admin_update ON public.voice_knowledge_sources FOR UPDATE TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY voice_knowledge_admin_delete ON public.voice_knowledge_sources FOR DELETE TO authenticated USING ((SELECT public.is_admin()));