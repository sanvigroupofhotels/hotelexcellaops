import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Startup Bundle & Lazy Loading Optimizations", () => {
  it("lazy-loads CopilotDrawer and WhatsAppPitchDialog and defers push auto-registration", () => {
    const src = read("src/routes/_authenticated.tsx");
    expect(src).toContain('import("@/components/copilot/copilot-drawer")');
    expect(src).toContain('import("@/components/whatsapp-pitch")');
    expect(src).toContain("DeferredPushRegistration");
    expect(src).toContain("requestIdleCallback");
    expect(src).toContain('role !== "kitchen" && role !== "housekeeping"');
  });

  it("lazy-loads AddBookingPaymentModal on the Home dashboard", () => {
    const src = read("src/routes/_authenticated/index.tsx");
    expect(src).toContain('import("@/components/add-booking-payment-modal")');
    expect(src).not.toContain('import { AddBookingPaymentModal } from "@/components/add-booking-payment-modal"');
  });

  it("loads Google Fonts non-render-blocking without string onLoad listener", () => {
    const src = read("src/routes/__root.tsx");
    expect(src).toContain('media: "print"');
    expect(src).toContain("fl.media = 'all'");
    expect(src).not.toContain('onLoad: "this.media=');
  });

  it("keeps Rollup native chunking (no manualChunks deadlock) and enforces a 3.5s splash safety timeout", () => {
    const viteSrc = read("vite.config.ts");
    const splashSrc = read("src/components/startup-splash.tsx");
    expect(viteSrc).not.toContain("manualChunks");
    expect(splashSrc).toContain("SPLASH_SAFETY_TIMEOUT_MS = 3500");
    expect(splashSrc).toContain("isReady: isReady || safetyExpired");
  });
});
