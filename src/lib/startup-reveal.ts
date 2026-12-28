export const STARTUP_REVEAL_KEY = "excella-crown-reveal-v1";

export function startupRevealAllowed(pathname: string) {
  return !/^\/(\.well-known|\.lovable|mcp|api|oauth|auth\/callback|portal|order-food|review|whatsapp-booking|booknow|booking-engine)(\/|\?|\.|$)/.test(pathname);
}

export function startupRevealKeyForProperty(propertyId?: string | null): string {
  const clean = (propertyId ?? "").trim();
  return clean && clean !== "hotel-excella" ? `${STARTUP_REVEAL_KEY}:${clean}` : STARTUP_REVEAL_KEY;
}

export function claimStartupReveal(
  storage: Pick<Storage, "getItem" | "setItem">,
  key: string = STARTUP_REVEAL_KEY,
) {
  try {
    if (storage.getItem(key)) return false;
    storage.setItem(key, "seen");
  } catch {
    // Storage restrictions must never prevent entry to the hotel application.
  }
  return true;
}

/** Delay the login reveal until the once-per-session 3.0s splash finishes resting/fading. */
export function entranceDelaySeconds() {
  if (typeof window === "undefined") return 0;
  try {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pending = !window.sessionStorage.getItem(STARTUP_REVEAL_KEY);
    return pending && !reduced ? 2.3 : 0;
  } catch {
    return 0;
  }
}
