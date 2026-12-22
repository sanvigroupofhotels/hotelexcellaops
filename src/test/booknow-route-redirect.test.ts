import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startupRevealAllowed } from "@/lib/startup-reveal";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Booking engine /booknow migration & 301 redirects", () => {
  it("registers /booknow in src/routes/booknow.tsx and routeTree.gen.ts", () => {
    const booknowSrc = readRepoFile("src/routes/booknow.tsx");
    expect(booknowSrc).toContain('createFileRoute("/booknow")');
    expect(booknowSrc).toContain("component: WhatsAppBooking");

    const routeTreeSrc = readRepoFile("src/routeTree.gen.ts");
    expect(routeTreeSrc).toContain("import { Route as BooknowRouteImport } from './routes/booknow'");
    expect(routeTreeSrc).toContain("path: '/booknow'");
  });

  it("issues an HTTP 301 redirect from /whatsapp-booking and legacy routes to /booknow", () => {
    const legacyPaths = [
      "src/routes/whatsapp-booking.tsx",
      "src/routes/be.index.tsx",
      "src/routes/be.$.tsx",
      "src/routes/booking-engine.index.tsx",
      "src/routes/booking-engine.search.tsx",
      "src/routes/booking-engine.review.tsx",
      "src/routes/booking-engine.checkout.tsx",
    ];

    for (const rel of legacyPaths) {
      const src = readRepoFile(rel);
      expect(src).toContain('to: "/booknow"');
      expect(src).toContain("statusCode: 301");
      expect(src).toContain("search:");
    }
  });

  it("redirects book.hotelexcella.in root in _authenticated.tsx to /booknow", () => {
    const authSrc = readRepoFile("src/routes/_authenticated.tsx");
    expect(authSrc).toContain('to: "/booknow"');
    expect(authSrc).not.toContain('to: "/whatsapp-booking"');
  });

  it("excludes /booknow from startup reveal splash", () => {
    expect(startupRevealAllowed("/booknow")).toBe(false);
    expect(startupRevealAllowed("/whatsapp-booking")).toBe(false);
  });
});
