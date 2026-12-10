import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NightAuditStatusBanner } from "@/routes/_authenticated/house-view";

describe("House View One-Click Night Audit & Readiness Banner", () => {
  it("renders amber conflict banner when pending check-ins or check-outs remain", () => {
    const html = renderToStaticMarkup(
      createElement(NightAuditStatusBanner, {
        ciN: 2,
        coN: 1,
        bd: "2026-12-09",
        isOverdue: true,
        onOpen: vi.fn(),
      }),
    );

    expect(html).toContain("Night Audit Pending");
    expect(html).toContain("Resolve");
    expect(html).toContain("09 Dec 2026");
  });

  it("renders emerald/gold readiness banner with Perform Night Audit CTA when conflicts reach 0", () => {
    const html = renderToStaticMarkup(
      createElement(NightAuditStatusBanner, {
        ciN: 0,
        coN: 0,
        bd: "2026-12-09",
        isOverdue: true,
        onOpen: vi.fn(),
      }),
    );

    expect(html).toContain("No pending conflicts");
    expect(html).toContain("Ready to Perform Night Audit");
    expect(html).toContain("Perform Night Audit");
  });

  it("hides banner during normal daytime hours before business date becomes overdue", () => {
    const html = renderToStaticMarkup(
      createElement(NightAuditStatusBanner, {
        ciN: 0,
        coN: 0,
        bd: "2026-12-10",
        isOverdue: false,
        onOpen: vi.fn(),
      }),
    );

    expect(html).toBe("");
  });

  it("wires NightAuditDialog directly to canonical performNightAuditNow engine with full cache invalidation", () => {
    const dialogSrc = readFileSync(resolve(process.cwd(), "src/components/night-audit-dialog.tsx"), "utf8");
    expect(dialogSrc).toContain("performNightAuditNow");
    expect(dialogSrc).toContain("propertyId: activePropertyId");
    expect(dialogSrc).not.toContain("performNightAudit(");
    expect(dialogSrc).toContain("Night audit completed. Business date advanced.");
    for (const key of ["house-view", "bookings", "night-audit", "property-night-audit-status"]) {
      expect(dialogSrc).toContain(`"${key}"`);
    }
  });

  it("provides an always-visible mobile Night Audit button inside House View", () => {
    const hvSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(hvSrc).toContain('aria-label="Night Audit"');
    expect(hvSrc).toContain("NightAuditStatusBanner");
  });
});
