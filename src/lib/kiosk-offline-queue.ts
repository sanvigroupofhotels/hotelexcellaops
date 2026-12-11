/**
 * Offline Attendance Kiosk Queue.
 * Persists punches under `heos_kiosk_offline_punches` in localStorage when hotel Wi-Fi drops
 * and flushes FIFO once connectivity returns.
 */

export const OFFLINE_KIOSK_QUEUE_KEY = "heos_kiosk_offline_punches";

export interface OfflineKioskPunchPayload {
  id: string;
  staffId: string;
  staffName: string;
  dateYmd: string;
  timeHHMM: string;
  method: "kiosk_face" | "self_kiosk" | "manual";
  action: "in" | "out" | "auto";
  selfieBase64?: string | null;
  lat?: number | null;
  lng?: number | null;
  gpsVerified?: boolean;
  distanceMeters?: number | null;
  faceDistance?: number | null;
  queuedAt: string;
}

export interface OfflineStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): OfflineStorageLike | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  return window.localStorage;
}

export function readOfflineKioskPunches(
  storage: OfflineStorageLike | null = getDefaultStorage(),
): OfflineKioskPunchPayload[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OFFLINE_KIOSK_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineKioskPunchPayload[]) : [];
  } catch {
    return [];
  }
}

export function writeOfflineKioskPunches(
  items: OfflineKioskPunchPayload[],
  storage: OfflineStorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  if (items.length === 0) {
    storage.removeItem(OFFLINE_KIOSK_QUEUE_KEY);
    return;
  }
  try {
    storage.setItem(OFFLINE_KIOSK_QUEUE_KEY, JSON.stringify(items));
  } catch {
    // Retry without optional selfieBase64 if localStorage quota is tight
    const slim = items.map(({ selfieBase64: _drop, ...rest }) => rest);
    storage.setItem(OFFLINE_KIOSK_QUEUE_KEY, JSON.stringify(slim));
  }
}

export function enqueueOfflineKioskPunch(
  punch: Omit<OfflineKioskPunchPayload, "id" | "queuedAt"> & { id?: string; queuedAt?: string },
  storage: OfflineStorageLike | null = getDefaultStorage(),
): OfflineKioskPunchPayload[] {
  const existing = readOfflineKioskPunches(storage);
  const entry: OfflineKioskPunchPayload = {
    ...punch,
    id: punch.id ?? `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    queuedAt: punch.queuedAt ?? new Date().toISOString(),
  };
  const next = [...existing, entry];
  writeOfflineKioskPunches(next, storage);
  return next;
}

export function isNetworkErrorForOfflineQueue(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network error") ||
    msg.includes("fetch failed") ||
    msg.includes("load failed") ||
    msg.includes("offline") ||
    msg.includes("err_internet_disconnected") ||
    msg.includes("econnrefused") ||
    msg.includes("timed out")
  );
}

/**
 * Flushes queued offline punches in FIFO order.
 * Stops early if connectivity fails again on a network error so remaining items stay queued.
 * Drops items that fail permanent business/validation errors while preserving remaining items.
 */
export async function flushOfflineKioskPunches(
  sender: (item: OfflineKioskPunchPayload) => Promise<unknown>,
  storage: OfflineStorageLike | null = getDefaultStorage(),
): Promise<{ syncedCount: number; remainingCount: number }> {
  const queue = readOfflineKioskPunches(storage);
  if (queue.length === 0) return { syncedCount: 0, remainingCount: 0 };

  let syncedCount = 0;
  const remaining: OfflineKioskPunchPayload[] = [];

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    try {
      await sender(item);
      syncedCount += 1;
    } catch (err) {
      if (isNetworkErrorForOfflineQueue(err)) {
        remaining.push(...queue.slice(i));
        break;
      }
      // Non-network rejection (e.g. locked month or invalid payload): drop or skip this entry
    }
  }

  writeOfflineKioskPunches(remaining, storage);
  return { syncedCount, remainingCount: remaining.length };
}
