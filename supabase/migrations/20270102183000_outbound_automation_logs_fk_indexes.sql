-- Non-blocking foreign-key lookup indexes for WebEngage Phase 2/3 automated delivery logs.
-- Applied only when automated email/WhatsApp sends are enabled.

CREATE INDEX IF NOT EXISTS outbound_automation_logs_booking_id_idx
  ON public.outbound_automation_logs (booking_id)
  WHERE booking_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS outbound_automation_logs_customer_id_idx
  ON public.outbound_automation_logs (customer_id)
  WHERE customer_id IS NOT NULL;
