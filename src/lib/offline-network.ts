export const OFFLINE_BOOKING_SAVE_MESSAGE =
  "You're offline. Your booking has not been saved. Please reconnect and try again.";

const NETWORK_ERROR_PATTERN =
  /failed to fetch|networkerror|network request failed|err_internet_disconnected|load failed|network error/i;

/**
 * Returns true when the browser reports offline status or the thrown error
 * represents a transport/connectivity failure rather than a server validation error.
 */
export function isOfflineOrNetworkError(err?: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  const message =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === "object" && err !== null && "message" in err
        ? String((err as { message?: unknown }).message ?? "")
        : String(err);
  return NETWORK_ERROR_PATTERN.test(message);
}

/**
 * Formats booking duplicate-check and submission errors into actionable user feedback.
 */
export function formatBookingSaveError(err: unknown): string {
  if (isOfflineOrNetworkError(err)) {
    return OFFLINE_BOOKING_SAVE_MESSAGE;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === "object" && err !== null && "message" in err) {
    const msg = String((err as { message?: unknown }).message ?? "").trim();
    if (msg) return msg;
  }
  return "Could not save booking. Please try again.";
}

/**
 * Runs the pre-save duplicate check and invokes `onProceed` only when online
 * and duplicate-free/confirmed. Network failures surface via `onError` without
 * clearing form state or triggering partial writes.
 */
export async function runBookingCreateAttempt(opts: {
  confirmNotDuplicate: () => Promise<boolean>;
  onProceed: () => void | Promise<void>;
  onError: (message: string) => void;
}): Promise<boolean> {
  if (isOfflineOrNetworkError()) {
    opts.onError(OFFLINE_BOOKING_SAVE_MESSAGE);
    return false;
  }
  try {
    const ok = await opts.confirmNotDuplicate();
    if (!ok) return false;
  } catch (err) {
    opts.onError(formatBookingSaveError(err));
    return false;
  }
  await opts.onProceed();
  return true;
}
