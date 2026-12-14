/**
 * Client-side offline retry queue for Housekeeping task completions.
 * Zero backend/SQL dependency — persists queued completions in localStorage
 * and flushes idempotently when connectivity returns.
 */
import type { CompleteTaskPayload } from "@/lib/hk-tasks";

export const HK_OFFLINE_QUEUE_KEY = "heos-hk-offline-completions-v1";

export interface OfflineTaskCompletionEntry {
  taskId: string;
  roomLabel: string;
  payload: CompleteTaskPayload;
  queuedAt: string;
}

export function readOfflineTaskQueue(): OfflineTaskCompletionEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HK_OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOfflineTaskQueue(entries: OfflineTaskCompletionEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    if (entries.length === 0) {
      window.localStorage.removeItem(HK_OFFLINE_QUEUE_KEY);
    } else {
      window.localStorage.setItem(HK_OFFLINE_QUEUE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function enqueueOfflineTaskCompletion(entry: Omit<OfflineTaskCompletionEntry, "queuedAt">): void {
  const existing = readOfflineTaskQueue().filter((e) => e.taskId !== entry.taskId);
  existing.push({ ...entry, queuedAt: new Date().toISOString() });
  writeOfflineTaskQueue(existing);
}

export function removeOfflineTaskCompletion(taskId: string): void {
  const next = readOfflineTaskQueue().filter((e) => e.taskId !== taskId);
  writeOfflineTaskQueue(next);
}

export function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("load failed") ||
    msg.includes("offline")
  );
}

export async function flushOfflineTaskQueue(
  executor: (taskId: string, payload: CompleteTaskPayload) => Promise<void>,
): Promise<{ synced: number; failed: number; remaining: OfflineTaskCompletionEntry[] }> {
  const queue = readOfflineTaskQueue();
  if (queue.length === 0) return { synced: 0, failed: 0, remaining: [] };
  let synced = 0;
  let failed = 0;
  const remaining: OfflineTaskCompletionEntry[] = [];
  for (const entry of queue) {
    try {
      await executor(entry.taskId, entry.payload);
      synced += 1;
    } catch {
      failed += 1;
      remaining.push(entry);
    }
  }
  writeOfflineTaskQueue(remaining);
  return { synced, failed, remaining };
}
