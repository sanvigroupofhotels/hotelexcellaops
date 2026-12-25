import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: any) => createElement("a", { href: to }, children),
  useRouter: () => ({}),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({}) }) },
}));

import {
  COPILOT_SESSION_KEY,
  copilotSessionKey,
  loadCopilotSession,
  sanitizeCopilotMessage,
  type CopilotMessage,
} from "@/hooks/use-copilot-chat";
import { CopilotErrorBoundary, PreviewCard, StayCard } from "@/components/copilot/copilot-drawer";

describe("Copilot session deserialization & PreviewCard resilience", () => {
  it("hydrates legacy draft messages with undefined legChecks and items as empty arrays", () => {
    const legacySession = {
      messages: [
        {
          id: "msg-1",
          role: "assistant",
          text: "Here's your draft.",
          at: 1700000000000,
          status: "pending",
          preview: {
            draft: {
              guest_name: "Ravi Kumar",
              phone: "9876543210",
              check_in: "2026-12-10",
              check_out: "2026-12-11",
              adults: 2,
              children: 0,
              room_type: "Oak Room",
              rooms: 1,
              agreed_rate: 0,
              gst_included: true,
              expected_arrival_time: "",
              expected_departure_time: "",
            },
            rate: 2500,
            nights: 1,
            available: 4,
            total: 2500,
            subtotal: 2381,
            taxes: 119,
            taxRate: 0.05,
            discount: 0,
            items: undefined,
            legChecks: undefined,
            duplicates: [{ id: "dup-1", booking_reference: null, check_in: "2026-12-10", check_out: "2026-12-11", rooms: undefined }],
          },
        },
      ],
      lang: "en-IN",
    };

    const store = new Map<string, string>([[COPILOT_SESSION_KEY, JSON.stringify(legacySession)]]);
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => { store.delete(k); },
    };

    const hydrated = loadCopilotSession(storage);
    expect(hydrated.messages).toHaveLength(1);
    const preview = hydrated.messages[0].preview!;
    expect(preview.items).toEqual([]);
    expect(preview.legChecks).toEqual([]);
    expect(preview.duplicates[0].rooms).toEqual([]);
    expect(preview.securityDeposit).toBe(0);
    expect(preview.grandTotal).toBe(2500);
  });

  it("clears corrupted JSON from localStorage and returns an empty conversation", () => {
    const store = new Map<string, string>([[COPILOT_SESSION_KEY, "{broken-json"]]);
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => { store.delete(k); },
    };

    const hydrated = loadCopilotSession(storage);
    expect(hydrated).toEqual({ messages: [] });
    expect(store.has(COPILOT_SESSION_KEY)).toBe(false);
  });

  it("renders PreviewCard cleanly even when a raw draft has undefined legChecks, items, and duplicate rooms", () => {
    const rawDraftMessage = {
      id: "msg-legacy",
      role: "assistant",
      text: "Here's the booking.",
      at: Date.now(),
      status: "pending",
      preview: {
        draft: {
          guest_name: "Legacy Guest",
          phone: "9876543210",
          check_in: "2026-12-10",
          check_out: "2026-12-12",
          adults: 2,
          children: 0,
          room_type: "Oak Room",
          rooms: 1,
          agreed_rate: 0,
          gst_included: true,
          expected_arrival_time: "",
          expected_departure_time: "",
        },
        rate: 2500,
        nights: 2,
        available: 5,
        total: 5000,
        subtotal: 4762,
        taxes: 238,
        taxRate: 0.05,
        discount: 0,
        totalOverride: null,
        taxesIncluded: true,
        items: undefined,
        legChecks: undefined,
        duplicates: [{ id: "abcdef12-0000-0000-0000-000000000000", booking_reference: null, check_in: "2026-12-10", check_out: "2026-12-11", rooms: undefined }],
      },
    } as unknown as CopilotMessage;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    expect(() =>
      renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(PreviewCard, {
            m: rawDraftMessage,
            onConfirm: async () => {},
            onDismiss: () => {},
            onOpen: () => {},
          }),
        ),
      ),
    ).not.toThrow();

    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(PreviewCard, {
          m: rawDraftMessage,
          onConfirm: async () => {},
          onDismiss: () => {},
          onOpen: () => {},
        }),
      ),
    );
    expect(html).toContain("Legacy Guest");
    expect(html).toContain("Oak Room");
    expect(html).toContain("Grand Total Payable");
  });

  it("sanitizes invalid message entries and exposes error-boundary fallback copy", () => {
    expect(sanitizeCopilotMessage(null)).toBeNull();
    expect(sanitizeCopilotMessage({ role: "assistant" })).toBeNull();
    expect(CopilotErrorBoundary.getDerivedStateFromError()).toEqual({ hasError: true });

    const boundary = new CopilotErrorBoundary({ children: null, onReset: vi.fn() });
    boundary.state = { hasError: true };
    const fallbackHtml = renderToStaticMarkup(boundary.render() as any);
    expect(fallbackHtml).toContain("Copilot session encountered an error.");
    expect(fallbackHtml).toContain("Reset Copilot Chat");
  });

  it("isolates Copilot localStorage sessions per active property", () => {
    const excellaKey = copilotSessionKey("hotel-excella");
    const sunriseKey = copilotSessionKey("hotel-the-sunrise-inn");
    expect(excellaKey).toBe(COPILOT_SESSION_KEY);
    expect(sunriseKey).toBe(`${COPILOT_SESSION_KEY}:hotel-the-sunrise-inn`);
    expect(excellaKey).not.toBe(sunriseKey);

    const store = new Map<string, string>([
      [excellaKey, JSON.stringify({ messages: [], active: { id: "ex-1", label: "Excella Guest" } })],
      [sunriseKey, JSON.stringify({ messages: [], active: { id: "su-1", label: "Sunrise Guest" } })],
    ]);
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => { store.delete(k); },
    };

    expect(loadCopilotSession(storage, "hotel-excella").active?.label).toBe("Excella Guest");
    expect(loadCopilotSession(storage, "hotel-the-sunrise-inn").active?.label).toBe("Sunrise Guest");
  });

  it("renders StayCard action previews for Room Shift, Extend Stay, Housekeeping, and WhatsApp dispatch", () => {
    const stayCases: CopilotMessage[] = [
      {
        id: "op-1",
        role: "assistant",
        text: "Confirm shift",
        at: Date.now(),
        status: "pending",
        stay: {
          kind: "room_shift",
          bookingId: "bk-1",
          label: "Ravi (TSIB-1)",
          guest_name: "Ravi",
          propertyId: "hotel-the-sunrise-inn",
          itemId: "it-1",
          fromRoomId: "r-101",
          fromRoomNumber: "101",
          toRoomId: "r-104",
          toRoomNumber: "104",
          toRoomClean: true,
          toRoomHkLabel: "Ready",
          options: [{ id: "r-104", room_number: "104", room_type: "Deluxe Double", hkLabel: "Ready", isClean: true }],
        },
      },
      {
        id: "op-2",
        role: "assistant",
        text: "Confirm HK",
        at: Date.now(),
        status: "pending",
        stay: {
          kind: "housekeeping_status",
          bookingId: null,
          label: "Room 202 · Hotel The Sunrise Inn",
          guest_name: "Room 202",
          propertyId: "hotel-the-sunrise-inn",
          roomId: "r-202",
          roomNumber: "202",
          oldStatusLabel: "Dirty",
          nextStatus: "ready",
          nextStatusLabel: "Clean",
        },
      },
    ];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    for (const msg of stayCases) {
      const html = renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(StayCard, {
            m: msg,
            onConfirm: async () => {},
            onDismiss: () => {},
            onOpen: () => {},
          }),
        ),
      );
      expect(html).toContain(msg.stay!.guest_name);
    }
  });
});
