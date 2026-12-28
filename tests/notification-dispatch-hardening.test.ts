import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Notification dispatch & portal soft-delete hardening", () => {
  const origSecret = process.env.PUSH_DISPATCH_SECRET;

  afterEach(() => {
    if (origSecret === undefined) delete process.env.PUSH_DISPATCH_SECRET;
    else process.env.PUSH_DISPATCH_SECRET = origSecret;
  });

  it("rejects non-UUID notification_id with 400 on both push-dispatch and notification-email-dispatch", async () => {
    process.env.PUSH_DISPATCH_SECRET = "dispatch-secret-xyz";
    const [{ Route: emailRoute }, { Route: pushRoute }] = await Promise.all([
      import("@/routes/api/public/notification-email-dispatch"),
      import("@/routes/api/public/push-dispatch"),
    ]);
    const emailPost = (emailRoute as any).options.server.handlers.POST;
    const pushPost = (pushRoute as any).options.server.handlers.POST;

    for (const handler of [emailPost, pushPost]) {
      const missingRes = await handler({
        request: new Request("https://example.test/api/public/dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-xyz", "content-type": "application/json" },
          body: JSON.stringify({}),
        }),
      });
      expect(missingRes.status).toBe(400);

      const invalidRes = await handler({
        request: new Request("https://example.test/api/public/dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-xyz", "content-type": "application/json" },
          body: JSON.stringify({ notification_id: "not-a-uuid" }),
        }),
      });
      expect(invalidRes.status).toBe(400);
    }
  });

  it("logs sanitized error message (not raw error object) in notification-email-dispatch and filters deleted_at in resolvePortalRef", () => {
    const emailSrc = readFileSync(
      resolve(process.cwd(), "src/routes/api/public/notification-email-dispatch.ts"),
      "utf8",
    );
    expect(emailSrc).toContain("e instanceof Error ? e.message : String(e)");

    const portalSrc = readFileSync(resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    const resolveBlock = portalSrc.slice(
      portalSrc.indexOf("export async function resolvePortalRef"),
      portalSrc.indexOf("async function tokenToBooking"),
    );
    expect(resolveBlock.match(/\.is\("deleted_at", null\)/g)?.length).toBe(2);
  });
});
