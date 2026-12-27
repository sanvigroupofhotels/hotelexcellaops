import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

let mockPathname = "/";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("a", props, children),
  useRouterState: ({ select }: { select?: (s: { location: { pathname: string } }) => string }) => {
    const state = { location: { pathname: mockPathname } };
    return select ? select(state) : state;
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: () => ({ data: [] }),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn(),
  };
});

vi.mock("@/components/whatsapp-pitch", () => ({ openWhatsAppPitch: vi.fn() }));
vi.mock("@/hooks/use-copilot-chat", () => ({
  COPILOT_SESSION_KEY: "test_copilot_session",
  getLastUserMessageEditState: () => ({ canEdit: false }),
  useCopilotChat: () => ({
    messages: [],
    loading: false,
    send: vi.fn(),
    reset: vi.fn(),
    stop: vi.fn(),
    setMessages: vi.fn(),
    editLastUserMessage: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-current-staff", () => ({ useCurrentStaff: () => ({ data: null }) }));
vi.mock("@/context/property-context", () => ({ useProperty: () => ({ activeProperty: { id: "p1", name: "Test" } }) }));
vi.mock("@/hooks/use-payment-modes", () => ({ usePaymentModes: () => ({ modes: [] }) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: null, session: null }) }));
vi.mock("@/hooks/use-role", () => ({ useUserRole: () => ({ role: "admin" }) }));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
  SheetContent: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
  SheetHeader: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
  SheetTitle: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
}));

const rootDir = process.cwd();

describe("DEF-MOD09-003: Mobile Copilot launcher does not overlap Voice AI KPI cards", () => {
  afterEach(() => {
    mockPathname = "/";
  });

  it("reserves bottom scroll clearance on /operations/voice-ai and uses reactive useRouterState in CopilotDrawer", () => {
    const voiceAiSrc = fs.readFileSync(
      path.join(rootDir, "src/routes/_authenticated/operations.voice-ai.tsx"),
      "utf8",
    );
    expect(voiceAiSrc).toContain("pb-24 md:p-6 md:pb-8");

    const copilotSrc = fs.readFileSync(
      path.join(rootDir, "src/components/copilot/copilot-drawer.tsx"),
      "utf8",
    );
    expect(copilotSrc).toContain("useRouterState");
    expect(copilotSrc).not.toContain("window.location.pathname");
    expect(copilotSrc).toContain("right-4 md:right-auto md:left-[17rem]");
  });

  it("positions launcher from router state rather than window.location.pathname across in-app navigation", async () => {
    const { CopilotDrawer } = await import("../src/components/copilot/copilot-drawer");

    mockPathname = "/";
    const homeHtml = renderToStaticMarkup(React.createElement(CopilotDrawer));
    expect(homeHtml).toContain("left-4 md:left-[17rem]");
    expect(homeHtml).not.toContain("right-4 md:right-auto");

    mockPathname = "/operations/voice-ai";
    const voiceHtml = renderToStaticMarkup(React.createElement(CopilotDrawer));
    expect(voiceHtml).toContain("right-4 md:right-auto md:left-[17rem]");

    mockPathname = "/bookings";
    const bookingsHtml = renderToStaticMarkup(React.createElement(CopilotDrawer));
    expect(bookingsHtml).toContain("left-4 md:left-[17rem]");
    expect(bookingsHtml).not.toContain("right-4 md:right-auto");
  });
});
