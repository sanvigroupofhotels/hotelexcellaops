-- Enable default Front Desk (fo_staff) access to Bookings list and Night Audit EOD Report.
INSERT INTO public.role_permissions (role_key, permission_key)
VALUES
  ('fo_staff', 'bookings.view'),
  ('fo_staff', 'reporting.night_audit.view')
ON CONFLICT DO NOTHING;
