import { validatePhoneNumber } from "@/lib/phone";

/** Uses the shared boolean phone validator, returning a form error only on failure. */
export function foodOrderPhoneError(phone: string): string | null {
  return validatePhoneNumber(phone) ? null : "Please enter a valid mobile number.";
}