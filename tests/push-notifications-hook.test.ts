import { describe, expect, it } from "vitest";
import { formatPushError, isInvalidStatePushError } from "@/hooks/use-push-notifications";

describe("Push notifications error formatting & InvalidState detection", () => {
  it("formats DOMException cleanly instead of [object DOMException]", () => {
    const err = new DOMException("Registration failed - push service error", "AbortError");
    expect(formatPushError(err)).toBe("AbortError: Registration failed - push service error");
  });

  it("detects InvalidStateError by DOMException name or message", () => {
    const byName = new DOMException("A subscription with a different applicationServerKey already exists", "InvalidStateError");
    expect(isInvalidStatePushError(byName)).toBe(true);
    expect(isInvalidStatePushError(new Error("already subscribed"))).toBe(true);
    expect(isInvalidStatePushError(new DOMException("push service error", "AbortError"))).toBe(false);
  });
});
