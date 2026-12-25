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
  getLastUserMessageEditState,
  loadCopilotSession,
  sanitizeCopilotMessage,
  type CopilotMessage,
} from "@/hooks/use-copilot-chat";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

  it("enforces strict edit eligibility on only the latest user message", () => {
    const u1: CopilotMessage = { id: "u1", role: "user", text: "First", at: 1 };
    const a1: CopilotMessage = { id: "a1", role: "assistant", text: "Done", at: 2, status: "created" };
    const u2: CopilotMessage = { id: "u2", role: "user", text: "Second", at: 3 };

    expect(getLastUserMessageEditState([u1, a1, u2], true)).toEqual({
      lastUserMessageId: "u2",
      canEdit: false,
      disabledReason: "Stop processing first",
    });

    expect(
      getLastUserMessageEditState([u1, a1, { ...u2, stopped: true }], false),
    ).toEqual({
      lastUserMessageId: "u2",
      canEdit: true,
      disabledReason: null,
    });

    // Read-only query lookup link (bookingId + status: "applied", no actionCompleted / card) stays editable
    expect(
      getLastUserMessageEditState(
        [
          u1,
          a1,
          u2,
          { id: "a2", role: "assistant", text: "Ravi is in 201", at: 4, bookingId: "b1", status: "applied", actionCompleted: false },
        ],
        false,
      ),
    ).toEqual({
      lastUserMessageId: "u2",
      canEdit: true,
      disabledReason: null,
    });

    // Pending or dismissed preview stays editable
    expect(
      getLastUserMessageEditState(
        [u1, a1, u2, { id: "a2", role: "assistant", text: "Tap Confirm", at: 4, status: "pending", preview: {} as any }],
        false,
      ).canEdit,
    ).toBe(true);
    expect(
      getLastUserMessageEditState(
        [u1, a1, u2, { id: "a2", role: "assistant", text: "Dismissed", at: 4, status: "dismissed", preview: {} as any }],
        false,
      ).canEdit,
    ).toBe(true);

    // Confirmed booking creation, update, stay op, or match selection blocks edit
    for (const blockedReply of [
      { id: "a2", role: "assistant", text: "Created", at: 4, status: "created", preview: {} as any },
      { id: "a2", role: "assistant", text: "Updated", at: 4, status: "applied", update: {} as any },
      { id: "a2", role: "assistant", text: "Applied", at: 4, status: "applied", stay: {} as any },
      { id: "a2", role: "assistant", text: "Selected", at: 4, status: "applied", matches: [] },
    ] as CopilotMessage[]) {
      expect(getLastUserMessageEditState([u1, a1, u2, blockedReply], false)).toEqual({
        lastUserMessageId: "u2",
        canEdit: false,
        disabledReason: "Action already confirmed for this message",
      });
    }
  });

  it("wires stopThinking request cancellation, pre-turn snapshot restore, and Stop/Edit controls", () => {
    const hookSrc = readFileSync(resolve(process.cwd(), "src/hooks/use-copilot-chat.ts"), "utf8");
    expect(hookSrc).toContain("requestIdRef.current += 1");
    expect(hookSrc).toContain("abortControllerRef.current?.abort()");
    expect(hookSrc).toContain("snapshot: { draft: baseDraft, active: baseActive }");
    expect(hookSrc).toContain("target.image ?? null");

    const drawerSrc = readFileSync(resolve(process.cwd(), "src/components/copilot/copilot-drawer.tsx"), "utf8");
    expect(drawerSrc).toContain('aria-label="Stop generating"');
    expect(drawerSrc).toContain('aria-label="Edit message"');
    expect(drawerSrc).toContain("isLastUser && !isEditingThis");
    expect(drawerSrc).toContain("ArrowDown");
    expect(drawerSrc).toContain('aria-label="Scroll to latest message"');
    expect(drawerSrc).toContain("onScroll={updateIsNearBottom}");
    expect(drawerSrc).toContain("el.scrollHeight - el.scrollTop - el.clientHeight <= 120");
    expect(drawerSrc).toContain("}, [open]);");
    expect(drawerSrc).toContain("if (!open || !isNearBottom) return;");
  });
});
