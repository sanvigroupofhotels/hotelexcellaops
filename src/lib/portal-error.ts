export const FRIENDLY_PORTAL_NETWORK_ERROR =
  "We had trouble connecting to the server. This usually happens due to a momentary network drop or poor mobile signal. Please check your internet connection and try again.";

export const PORTAL_NOT_FOUND_ERROR = "Booking link not found or expired";

/**
 * Sanitizes guest portal fetch/server errors so guests never see raw technical
 * errors ("The request was denied.", "Failed to fetch", "TypeError", stack traces, etc.).
 * Preserves "Booking link not found or expired" only on true 404 / not-found errors.
 */
export function sanitizePortalError(error: unknown): string {
  const errObj = error as Record<string, any> | null | undefined;
  const status = Number(errObj?.status ?? errObj?.statusCode ?? 0);
  const raw =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : (errObj?.message ?? errObj?.error?.message ?? errObj?.body?.message ?? errObj?.data?.message ?? "");
  const msg = typeof raw === "string" ? raw.trim() : "";

  if (status === 404 || /booking link not found|not found or expired/i.test(msg)) {
    return PORTAL_NOT_FOUND_ERROR;
  }

  if (!msg) return FRIENDLY_PORTAL_NETWORK_ERROR;

  const isTechnical =
    /^[\[{]/.test(msg) ||
    /"code":\s*"invalid_/i.test(msg) ||
    /zoderror|zod/i.test(msg) ||
    /^\s*at\s+/m.test(msg) ||
    /the request was denied|request denied|failed to fetch|networkerror|load failed|typeerror|unauthorized|forbidden|internal server/i.test(
      msg,
    ) ||
    msg.length > 220;

  return isTechnical ? FRIENDLY_PORTAL_NETWORK_ERROR : msg;
}
