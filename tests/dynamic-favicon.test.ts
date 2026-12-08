import { afterEach, describe, expect, it } from "vitest";
import { setBrowserTabBranding } from "@/lib/dynamic-favicon";

type FakeLink = {
  rel: string;
  href: string;
  type: string;
  sizes?: string;
  removed?: boolean;
  setAttribute: (name: string, val: string) => void;
  removeAttribute: (name: string) => void;
  remove: () => void;
};

function createFakeLink(initial: Partial<FakeLink>): FakeLink {
  const link: FakeLink = {
    rel: initial.rel ?? "",
    href: initial.href ?? "",
    type: initial.type ?? "",
    sizes: initial.sizes,
    removed: false,
    setAttribute(name, val) {
      if (name === "sizes") link.sizes = val;
    },
    removeAttribute(name) {
      if (name === "sizes") delete link.sizes;
    },
    remove() {
      link.removed = true;
    },
  };
  return link;
}

describe("setBrowserTabBranding", () => {
  const originalDocument = globalThis.document;

  afterEach(() => {
    if (originalDocument === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      globalThis.document = originalDocument;
    }
  });

  function installFakeDocument(initialLinks: FakeLink[]) {
    const links = [...initialLinks];
    const fakeDoc = {
      title: "Hotel Excella Operations",
      head: {
        appendChild: (node: FakeLink) => {
          links.push(node);
          return node;
        },
      },
      createElement: () => createFakeLink({}),
      querySelectorAll: (selector: string) => {
        if (selector === "link[rel~='icon']") {
          return links.filter((l) => !l.removed && l.rel.split(/\s+/).includes("icon"));
        }
        return [];
      },
      querySelector: (selector: string) => {
        if (selector === "link[rel='apple-touch-icon']") {
          return links.find((l) => !l.removed && l.rel === "apple-touch-icon") ?? null;
        }
        return null;
      },
    };
    (globalThis as unknown as { document: typeof fakeDoc }).document = fakeDoc;
    return { fakeDoc, links };
  }

  it("sets Sunrise Inn title, Gold TSI SVG favicon, removes Excella static links, and sets TSI touch icon", () => {
    const iconSvg = createFakeLink({ rel: "icon", href: "/favicon-excella.svg", type: "image/svg+xml" });
    const icon192 = createFakeLink({ rel: "icon", href: "/icon-192.png", type: "image/png", sizes: "192x192" });
    const icon512 = createFakeLink({ rel: "icon", href: "/icon-512.png", type: "image/png", sizes: "512x512" });
    const touch = createFakeLink({ rel: "apple-touch-icon", href: "/icon-192.png", sizes: "192x192" });
    const { fakeDoc } = installFakeDocument([iconSvg, icon192, icon512, touch]);

    setBrowserTabBranding("hotel-the-sunrise-inn", "Hotel The Sunrise Inn");

    expect(fakeDoc.title).toBe("Hotel The Sunrise Inn — Guest Portal");
    expect(iconSvg.href).toBe("/favicon-tsi.svg");
    expect(iconSvg.type).toBe("image/svg+xml");
    expect(iconSvg.sizes).toBe("any");
    expect(icon192.removed).toBe(true);
    expect(icon512.removed).toBe(true);
    expect(touch.href).toBe("/icon-tsi-192.png");
  });

  it("sets Excella crown favicon and title for Hotel Excella bookings", () => {
    const icon = createFakeLink({ rel: "icon", href: "/favicon-tsi.svg", type: "image/svg+xml" });
    const touch = createFakeLink({ rel: "apple-touch-icon", href: "/icon-tsi-192.png" });
    const { fakeDoc } = installFakeDocument([icon, touch]);

    setBrowserTabBranding("hotel-excella", "Hotel Excella");

    expect(fakeDoc.title).toBe("Hotel Excella — Guest Portal");
    expect(icon.href).toBe("/favicon-excella.svg");
    expect(icon.type).toBe("image/svg+xml");
    expect(touch.href).toBe("/icon-192.png");
  });

  it("uses uploaded custom property logo when provided", () => {
    const { fakeDoc, links } = installFakeDocument([
      createFakeLink({ rel: "apple-touch-icon", href: "/icon-192.png" }),
    ]);

    setBrowserTabBranding("hotel-sanvi-grand", "Hotel Sanvi Grand", "https://cdn.example.com/sanvi.png");

    expect(fakeDoc.title).toBe("Hotel Sanvi Grand — Guest Portal");
    const createdIcon = links.find((l) => l.rel === "icon");
    expect(createdIcon?.href).toBe("https://cdn.example.com/sanvi.png");
    expect(createdIcon?.type).toBe("image/png");
  });
});
