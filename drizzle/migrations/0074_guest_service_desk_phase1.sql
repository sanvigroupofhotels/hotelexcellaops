-- Phase 1: Guest Service Desk & In-Room QR Concierge
-- Adds room-level knowledge base (guide_notes) and SLA/source attribution
-- columns on existing canonical operations tables (zero duplicate ticket tables).

ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS guide_notes jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.housekeeping_tasks
  ADD COLUMN IF NOT EXISTS sla_minutes integer NULL,
  ADD COLUMN IF NOT EXISTS sla_due_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS request_source text NOT NULL DEFAULT 'staff';

ALTER TABLE public.hk_restock_requests
  ADD COLUMN IF NOT EXISTS sla_minutes integer NULL,
  ADD COLUMN IF NOT EXISTS sla_due_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS request_source text NOT NULL DEFAULT 'staff';

ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS sla_minutes integer NULL,
  ADD COLUMN IF NOT EXISTS sla_due_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS request_source text NOT NULL DEFAULT 'portal';
