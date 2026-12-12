import { afterEach, describe, expect, it, vi } from "vitest";
import { AVAILABILITY_TIMEOUT_MS, withAvailabilityTimeout } from "@/lib/whatsapp-availability";

afterEach(() => vi.useRealTimers());

describe("WhatsApp availability recovery", () => {
  it("returns loaded rooms without waiting for the deadline", async () => {
    expect(await withAvailabilityTimeout(Promise.resolve(["Oak", "Mapple"]))).toEqual(["Oak", "Mapple"]);
  });
  it("ends a stalled request after ten seconds", async () => {
    vi.useFakeTimers();
    const result = withAvailabilityTimeout(new Promise<never>(() => {}));
    const rejected = expect(result).rejects.toThrow("Availability is taking too long. Please retry.");
    await vi.advanceTimersByTimeAsync(AVAILABILITY_TIMEOUT_MS);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("propagates network failure and permits a successful retry", async () => {
    await expect(withAvailabilityTimeout(Promise.reject(new Error("Offline")))).rejects.toThrow("Offline");
    expect(await withAvailabilityTimeout(Promise.resolve({ available: 3 }))).toEqual({ available: 3 });
  });
});