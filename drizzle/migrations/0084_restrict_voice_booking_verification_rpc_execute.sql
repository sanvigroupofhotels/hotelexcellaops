REVOKE ALL ON FUNCTION public.consume_voice_booking_verification_attempt(uuid, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_voice_booking_verification_attempt(uuid, text, integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.consume_voice_booking_verification_attempt(uuid, text, integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.consume_voice_booking_verification_attempt(uuid, text, integer, integer) TO service_role;