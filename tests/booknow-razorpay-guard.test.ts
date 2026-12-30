import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("booknow Razorpay re-entrancy guard", () => {
  it("guards handlePayOnline synchronously with payInFlightRef and busyMode", () => {
    const src = readFileSync(resolve(process.cwd(), "src/routes/booknow.tsx"), "utf8");
    expect(src).toContain("const payInFlightRef = useRef(false);");
    expect(src).toContain("if (payInFlightRef.current || busyMode !== null) return;");
    expect(src).toContain("payInFlightRef.current = true;");

    // Releases lock on SDK missing, handler error/success, ondismiss, and catch
    const releases = src.match(/payInFlightRef\.current = false;/g) ?? [];
    expect(releases.length).toBeGreaterThanOrEqual(5);
  });
});
