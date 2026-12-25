import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const { permState, roleState } = vi.hoisted(() => ({
  permState: { isLoading: true, canView: false },
  roleState: { isKitchen: true, isHousekeeping: false, canManage: true },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: any) => ({ ...opts, useSearch: () => ({}) }),
  Link: ({ children }: any) => createElement("a", null, children),
  useSearch: () => ({}),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn(async () => ({})),
  };
});

vi.mock("@/integrations/supabase/client", () => {
  const chain: any = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "then") {
          return (resolve: any) => resolve({ data: [], error: null });
        }
        return () => chain;
      },
    },
  );
  return { supabase: { from: vi.fn(() => chain), rpc: vi.fn(async () => ({ data: [], error: null })) } };
});

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    isLoading: permState.isLoading,
    has: (key: string) => (key === "reporting.payments.view" ? permState.canView : false),
  }),
}));

vi.mock("@/hooks/use-role", () => ({
  useUserRole: () => roleState,
}));

vi.mock("@/context/property-context", () => ({
  useActivePropertyId: () => "hotel-excella",
  useProperty: () => ({
    activeProperty: { id: "hotel-excella", name: "Hotel Excella" },
    isAllPropertiesMode: false,
  }),
}));

vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { id: "u1", email: "staff@hotelexcella.in", user_metadata: {} } }),
}));

vi.mock("@/lib/check-times", () => ({
  useOpsTimeLabels: () => ({
    checkInLabel: "1:00 PM",
    checkOutLabel: "11:00 AM",
    earlyOptions: [],
    lateOptions: [],
  }),
}));

vi.mock("@/components/topbar", () => ({
  Topbar: ({ title }: any) => createElement("div", null, title),
}));

vi.mock("@/components/service-desk/staff-voice-intake", () => ({
  StaffVoiceIntakeButton: () => null,
}));

vi.mock("@/components/service-desk/room-qr-placard", () => ({
  RoomQrPlacardsModal: () => null,
}));

vi.mock("@/components/add-booking-payment-modal", () => ({
  AddBookingPaymentModal: () => null,
}));

import { StayItemsList } from "@/components/shared/stay-items-list";
import { PaymentsReportsPage } from "@/routes/_authenticated/payments-reports";
import { Route as ServiceDeskRoute } from "@/routes/_authenticated/operations.service-desk";

const ROOT = process.cwd();

describe("Phase 3.6 React Hooks order regression (#310)", () => {
  it("StayItemsList declares useOpsTimeLabels before early return and renders empty & populated states", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/components/shared/stay-items-list.tsx"), "utf8");
    expect(src.indexOf("useOpsTimeLabels()")).toBeLessThan(src.indexOf("if (!items?.length) return null;"));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    expect(() =>
      renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(StayItemsList, { items: [] }))),
    ).not.toThrow();
    expect(() =>
      renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(StayItemsList, {
            items: [
              {
                id: "i1",
                room_type: "Oak Room",
                rooms: 1,
                adults: 2,
                children: 0,
                check_in: "2026-12-26",
                check_out: "2026-12-27",
                rate: 3000,
                subtotal: 3000,
              },
            ],
          }),
        ),
      ),
    ).not.toThrow();
  });

  it("PaymentsReportsPage declares all useMemo hooks before permission returns and renders all permission states", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/routes/_authenticated/payments-reports.tsx"), "utf8");
    const lastMemoIdx = src.lastIndexOf("const totals = useMemo");
    const loadingReturnIdx = src.indexOf("if (permissionsLoading) return");
    const deniedReturnIdx = src.indexOf("if (!canView) {");
    expect(lastMemoIdx).toBeGreaterThan(-1);
    expect(lastMemoIdx).toBeLessThan(loadingReturnIdx);
    expect(loadingReturnIdx).toBeLessThan(deniedReturnIdx);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderPage = () =>
      renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(PaymentsReportsPage)));

    permState.isLoading = true;
    permState.canView = false;
    expect(renderPage).not.toThrow();

    permState.isLoading = false;
    permState.canView = true;
    expect(renderPage).not.toThrow();

    permState.canView = false;
    expect(renderPage).not.toThrow();
  });

  it("ServiceDeskBoard declares all hooks before isKitchen early return and renders both role states", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/routes/_authenticated/operations.service-desk.tsx"), "utf8");
    const lastMemoIdx = src.lastIndexOf("const filtered = useMemo");
    const kitchenReturnIdx = src.indexOf("if (isKitchen) {");
    expect(lastMemoIdx).toBeGreaterThan(-1);
    expect(lastMemoIdx).toBeLessThan(kitchenReturnIdx);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ServiceDeskBoard = (ServiceDeskRoute as any).component;
    const renderBoard = () =>
      renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(ServiceDeskBoard)));

    roleState.isKitchen = true;
    expect(renderBoard).not.toThrow();

    roleState.isKitchen = false;
    expect(renderBoard).not.toThrow();
  });
});
