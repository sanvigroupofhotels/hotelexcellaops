import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "u1" } } })) },
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          order: vi.fn(async () => ({ data: [], error: null })),
        })),
      })),
    })),
  },
}));

vi.mock("@/hooks/use-current-staff", () => ({
  useCurrentStaff: () => ({ name: "Staff", role: "admin" }),
}));

vi.mock("@/hooks/use-charge-categories", () => ({
  useChargeCategories: () => ({
    values: ["Food Order", "Laundry", "Extra Bed"],
    modeFor: () => "per_booking",
  }),
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: any) => (open ? createElement("div", null, children) : null),
  DialogContent: ({ children }: any) => createElement("div", null, children),
  DialogHeader: ({ children }: any) => createElement("div", null, children),
  DialogTitle: ({ children }: any) => createElement("h2", null, children),
  DialogFooter: ({ children }: any) => createElement("div", null, children),
}));

import { ChargeFormDialog } from "@/components/in-house-charges-section";

describe("ChargeFormDialog hook-order regression (#310)", () => {
  it("declares all hooks before early returns (open=false / loading)", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/components/in-house-charges-section.tsx"),
      "utf8",
    );
    const fnStart = src.indexOf("export function ChargeFormDialog");
    const bodyStart = src.indexOf("function ChargeFormBody");
    const wrapperSrc = src.slice(fnStart, bodyStart);
    const earlyReturnIdx = wrapperSrc.indexOf("if (!open) return null;");
    const useMemoIdx = wrapperSrc.indexOf("useMemo(");
    expect(earlyReturnIdx).toBeGreaterThan(-1);
    expect(useMemoIdx).toBeGreaterThan(-1);
    expect(useMemoIdx).toBeLessThan(earlyReturnIdx);
  });

  it("renders cleanly when closed and when opened", () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const closedHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(ChargeFormDialog, {
          open: false,
          onOpenChange: () => {},
          bookingId: "bk-1",
          categories: ["Food Order"],
          editing: null,
          items: [{ id: "it-1", item_status: "Confirmed", room_type: "Oak Room" }],
          rooms: [{ id: "r-1", room_number: "101" }],
        }),
      ),
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(ChargeFormDialog, {
          open: true,
          onOpenChange: () => {},
          bookingId: "bk-1",
          categories: ["Food Order"],
          editing: null,
          items: [{ id: "it-1", item_status: "Confirmed", room_type: "Oak Room" }],
          rooms: [{ id: "r-1", room_number: "101" }],
        }),
      ),
    );
    expect(openHtml).toContain("Add In-House Charge");
  });
});
