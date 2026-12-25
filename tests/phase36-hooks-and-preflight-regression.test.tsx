import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Minimal deterministic DOM shim for react-dom/client createRoot() in Node without adding jsdom/happy-dom.
function installMinimalDom() {
  if (typeof globalThis.document !== "undefined") return;

  class MiniNode {
    nodeType: number;
    nodeName: string;
    parentNode: MiniNode | null = null;
    childNodes: MiniNode[] = [];
    ownerDocument: any = null;
    constructor(nodeType: number, nodeName: string) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    appendChild(child: MiniNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child: MiniNode, ref: MiniNode | null) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      child.parentNode = this;
      if (idx === -1) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child: MiniNode) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(val: string) {
      this.childNodes = val ? [new MiniText(String(val))] : [];
    }
  }

  class MiniText extends MiniNode {
    data: string;
    constructor(text: string) {
      super(3, "#text");
      this.data = text;
    }
    get nodeValue() {
      return this.data;
    }
    set nodeValue(v: string) {
      this.data = v;
    }
    get textContent() {
      return this.data;
    }
    set textContent(v: string) {
      this.data = v;
    }
  }

  class MiniComment extends MiniNode {
    data: string;
    constructor(text: string) {
      super(8, "#comment");
      this.data = text;
    }
    get textContent() {
      return "";
    }
  }

  class MiniElement extends MiniNode {
    tagName: string;
    namespaceURI = "http://www.w3.org/1999/xhtml";
    attributes: Record<string, string> = {};
    style: Record<string, string> = {};
    className = "";
    disabled = false;
    value = "";
    checked = false;
    selected = false;
    get options() {
      return this.childNodes.filter((c) => c.nodeName === "OPTION");
    }
    constructor(tag: string) {
      super(1, tag.toUpperCase());
      this.tagName = tag.toUpperCase();
    }
    setAttribute(k: string, v: string) {
      this.attributes[k] = String(v);
    }
    removeAttribute(k: string) {
      delete this.attributes[k];
    }
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() {
      return true;
    }
  }

  const doc: any = {
    nodeType: 9,
    documentElement: new MiniElement("html"),
    head: new MiniElement("head"),
    body: new MiniElement("body"),
    activeElement: null as any,
    createElement: (tag: string) => {
      const el = new MiniElement(tag);
      el.ownerDocument = doc;
      return el;
    },
    createElementNS: (_ns: string, tag: string) => {
      const el = new MiniElement(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode: (t: string) => {
      const n = new MiniText(t);
      n.ownerDocument = doc;
      return n;
    },
    createComment: (t: string) => {
      const n = new MiniComment(t);
      n.ownerDocument = doc;
      return n;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  doc.activeElement = doc.body;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).window = globalThis;
  (globalThis as any).document = doc;
  (globalThis as any).HTMLElement = MiniElement;
  (globalThis as any).HTMLIFrameElement = class MiniIFrame extends MiniElement {};
  (globalThis as any).HTMLInputElement = MiniElement;
  (globalThis as any).HTMLTextAreaElement = MiniElement;
  (globalThis as any).HTMLSelectElement = MiniElement;
  (globalThis as any).HTMLButtonElement = MiniElement;
  (globalThis as any).ShadowRoot = class MiniShadowRoot extends MiniNode {};
  (globalThis as any).Element = MiniElement;
  (globalThis as any).Node = MiniNode;
}

const { permState, roleState } = vi.hoisted(() => ({
  permState: { isLoading: true, canView: false },
  roleState: { isKitchen: true, isHousekeeping: false, canManage: true },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => (opts: any) => ({ ...opts, useSearch: () => ({}) }),
    lazyRouteComponent: (loader: any) => loader,
    Link: ({ children }: any) => createElement("a", null, children),
    useSearch: () => ({}),
  };
});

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
  return {
    supabase: {
      from: vi.fn(() => chain),
      rpc: vi.fn(async () => ({ data: [], error: null })),
    },
  };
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

let activeRoot: ReturnType<typeof createRoot> | null = null;

beforeAll(() => {
  installMinimalDom();
});

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
});

describe("Phase 3.6 React Hooks order regression (#310 — same-mount transitions)", () => {
  it("StayItemsList transitions empty -> populated -> empty on the same mounted instance", async () => {
    const container = document.createElement("div");
    activeRoot = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderWith = async (items: any[]) =>
      act(async () => {
        activeRoot!.render(
          createElement(QueryClientProvider, { client: qc }, createElement(StayItemsList, { items })),
        );
      });

    await renderWith([]);
    expect(container.textContent).toBe("");

    await renderWith([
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
    ]);
    expect(container.textContent).toContain("Oak Room");
    expect(container.textContent).toContain("3,000");

    await renderWith([]);
    expect(container.textContent).toBe("");
  });

  it("PaymentsReportsPage transitions loading -> authorized -> denied on the same mounted instance", async () => {
    const container = document.createElement("div");
    activeRoot = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    permState.isLoading = true;
    permState.canView = false;
    await act(async () => {
      activeRoot!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(PaymentsReportsPage, { key: "page" })),
      );
    });
    expect(container.textContent).not.toContain("Payments Reports");
    expect(container.textContent).not.toContain("Admins only.");

    permState.isLoading = false;
    permState.canView = true;
    await act(async () => {
      activeRoot!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(PaymentsReportsPage, { key: "page" })),
      );
    });
    expect(container.textContent).toContain("Payments Reports");

    permState.canView = false;
    await act(async () => {
      activeRoot!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(PaymentsReportsPage, { key: "page" })),
      );
    });
    expect(container.textContent).toContain("Admins only.");
  });

  it("ServiceDeskBoard transitions isKitchen true -> false -> true on the same mounted instance", async () => {
    const container = document.createElement("div");
    activeRoot = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ServiceDeskBoard = (ServiceDeskRoute as any).component;

    roleState.isKitchen = true;
    await act(async () => {
      activeRoot!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(ServiceDeskBoard, { key: "sd" })),
      );
    });
    expect(container.textContent).toContain("Service Desk is not available for third-party kitchen accounts.");

    roleState.isKitchen = false;
    await act(async () => {
      activeRoot!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(ServiceDeskBoard, { key: "sd" })),
      );
    });
    expect(container.textContent).toContain("Service Desk");
    expect(container.textContent).toContain("Open Tickets");

    roleState.isKitchen = true;
    await act(async () => {
      activeRoot!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(ServiceDeskBoard, { key: "sd" })),
      );
    });
    expect(container.textContent).toContain("Service Desk is not available for third-party kitchen accounts.");
  });
});
