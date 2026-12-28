import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Minimal DOM shim for mounting CopilotDrawer + real TanStack Router in Node (no jsdom dependency in repo).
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
    constructor(tag: string) {
      super(1, tag.toUpperCase());
      this.tagName = tag.toUpperCase();
    }
    setAttribute(k: string, v: string) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
    }
    getAttribute(k: string) {
      return this.attributes[k] ?? null;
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
    querySelectorAll: () => [],
  };

  doc.activeElement = doc.body;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).window = globalThis;
  (globalThis as any).self = globalThis;
  (globalThis as any).addEventListener = () => {};
  (globalThis as any).removeEventListener = () => {};
  (globalThis as any).scrollTo = () => {};
  (globalThis as any).MutationObserver = class {
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  };
  (globalThis as any).document = doc;
  (globalThis as any).HTMLElement = MiniElement;
  (globalThis as any).HTMLIFrameElement = class MiniIFrame extends MiniElement {};
  (globalThis as any).HTMLInputElement = MiniElement;
  (globalThis as any).HTMLTextAreaElement = MiniElement;
  (globalThis as any).HTMLSelectElement = MiniElement;
  (globalThis as any).HTMLButtonElement = MiniElement;
  (globalThis as any).ShadowRoot = class MiniShadowRoot extends MiniNode {};
}

function findElements(node: any, predicate: (el: any) => boolean): any[] {
  const out: any[] = [];
  if (!node) return out;
  if (node.nodeType === 1 && predicate(node)) out.push(node);
  for (const child of node.childNodes ?? []) {
    out.push(...findElements(child, predicate));
  }
  return out;
}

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
  let root: Root | null = null;
  let container: any = null;

  beforeAll(() => {
    installMinimalDom();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (container && container.parentNode) {
      container.parentNode.removeChild(container);
      container = null;
    }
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
    expect(voiceAiSrc).toContain("pb-24 md:p-6");
    expect(voiceAiSrc).toContain("grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4");
  });

  it("reactively repositions mounted CopilotDrawer launcher during real TanStack Router client-side navigation", async () => {
    const { CopilotDrawer } = await import("../src/components/copilot/copilot-drawer");

    const rootRoute = createRootRoute({
      component: () =>
        React.createElement(
          React.Fragment,
          null,
          React.createElement(Outlet),
          React.createElement(CopilotDrawer),
        ),
    });
    const homeRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => React.createElement("div", null, "Home"),
    });
    const voiceAiRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/operations/voice-ai",
      component: () => React.createElement("div", null, "Voice AI"),
    });
    const bookingsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/bookings",
      component: () => React.createElement("div", null, "Bookings"),
    });

    const routeTree = rootRoute.addChildren([homeRoute, voiceAiRoute, bookingsRoute]);
    const memoryHistory = createMemoryHistory({ initialEntries: ["/"] });
    const router = createRouter({ routeTree, history: memoryHistory });
    await router.load();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(React.createElement(RouterProvider, { router }));
    });

    const getLauncher = () =>
      findElements(
        container,
        (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Open HEOS Copilot",
      )[0];

    expect(getLauncher()).toBeDefined();
    expect(getLauncher().className).toContain("left-4 md:left-[17rem]");
    expect(getLauncher().className).not.toContain("right-4");

    await act(async () => {
      await router.navigate({ to: "/operations/voice-ai" });
    });
    expect(getLauncher().className).toContain("right-4 md:right-auto md:left-[17rem]");

    await act(async () => {
      await router.navigate({ to: "/bookings" });
    });
    expect(getLauncher().className).toContain("left-4 md:left-[17rem]");
    expect(getLauncher().className).not.toContain("right-4");
  });
});
