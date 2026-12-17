import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveNotificationRoute } from "@/lib/notification-routing";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("WhatsApp Inbox deep-linking, chunk resilience & Copilot early check-in", () => {
  it("routes lead notifications directly to /whatsapp-inbox?leadId=<id>", () => {
    expect(
      resolveNotificationRoute({
        entity_type: "lead",
        entity_id: "lead-abc-123",
        metadata: { lead_id: "lead-abc-123" },
      }),
    ).toBe("/whatsapp-inbox?leadId=lead-abc-123");

    expect(
      resolveNotificationRoute({
        metadata: { source_channel: "WhatsApp", lead_id: "lead-xyz" },
      }),
    ).toBe("/whatsapp-inbox?leadId=lead-xyz");

    const leadsSrc = readRepoFile("src/lib/leads.functions.ts");
    expect(leadsSrc).toContain("url: `/whatsapp-inbox?leadId=${encodeURIComponent(l.id)}`");

    const inboxSrc = readRepoFile("src/routes/_authenticated/whatsapp-inbox.tsx");
    expect(inboxSrc).toContain("validateSearch");
    expect(inboxSrc).toContain("Route.useSearch()");
    expect(inboxSrc).toContain("scrollIntoView");
  });

  it("recovers from stale Vite chunks via lazyWithRetry and vite:preloadError", () => {
    const lazySrc = readRepoFile("src/lib/lazy-retry.ts");
    expect(lazySrc).toContain("chunk_reload_retry");
    expect(lazySrc).toContain("window.location.reload()");

    const rootSrc = readRepoFile("src/routes/__root.tsx");
    expect(rootSrc).toContain("vite:preloadError");

    const authSrc = readRepoFile("src/routes/_authenticated.tsx");
    expect(authSrc).toContain("lazyWithRetry");
  });

  it("wires resolveEarlyCheckInWindow and syncExpectedTimes into Copilot bookings", () => {
    const cbSrc = readRepoFile("src/lib/copilot-booking.ts");
    expect(cbSrc).toContain("resolveEarlyCheckInWindow");
    expect(cbSrc).toContain("syncExpectedTimes");

    const fnSrc = readRepoFile("src/lib/copilot.functions.ts");
    expect(fnSrc).toContain("Standard check-in is 1:00 PM (13:00)");
  });
});
