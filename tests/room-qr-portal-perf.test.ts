import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Room QR Portal SSR & Latency Optimization", () => {
  it("preloads roomToken session in route loader to eliminate client waterfall", () => {
    const src = readFileSync(resolve(process.cwd(), "src/routes/portal.index.tsx"), "utf8");
    expect(src).toContain("loaderDeps:");
    expect(src).toContain("loader: async ({ deps })");
    expect(src).toContain("Route.useLoaderData()");
    expect(src).toContain("initialData: preloadedRoomSession ?? undefined");
  });

  it("keeps resolveRoomPortalSession to a single indexed rooms lookup", () => {
    const fns = readFileSync(resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    const resolveBlock = fns.slice(
      fns.indexOf("export const resolveRoomPortalSession"),
      fns.indexOf("export const submitRoomServiceRequest"),
    );
    expect(resolveBlock).toContain('.eq("service_qr_token", data.roomToken)');
    expect(resolveBlock).not.toContain("booking_room_assignments");
  });
});
