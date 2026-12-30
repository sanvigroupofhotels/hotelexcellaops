export type MarketingConsentState = "not_asked" | "opted_in" | "opted_out";

export type MarketingConsentSource = "staff" | "booknow" | "portal" | "import";

export function toConsentState(val: boolean | null | undefined): MarketingConsentState {
  if (val === true) return "opted_in";
  if (val === false) return "opted_out";
  return "not_asked";
}

export function fromConsentState(state: MarketingConsentState): boolean | null {
  if (state === "opted_in") return true;
  if (state === "opted_out") return false;
  return null;
}

/**
 * Phase II manual 1-click outreach (Follow-Up Queue / Segment CSV):
 * allowed for "not_asked" (NULL) and "opted_in" (TRUE); blocked for "opted_out" (FALSE).
 */
export function isManualOutreachAllowed(val: boolean | null | undefined): boolean {
  return val !== false;
}

/**
 * Phase III automated outreach (WABA / scheduled email):
 * strictly requires explicit opt-in (TRUE). Never sends to NULL or FALSE.
 */
export function isAutomatedOutreachAllowed(val: boolean | null | undefined): boolean {
  return val === true;
}

export function formatConsentLabel(val: boolean | null | undefined): string {
  if (val === true) return "Opted in";
  if (val === false) return "Opted out";
  return "Not asked";
}
