import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const queriedIds: string[] = [];

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "notifications") {
        return {
          select: () => ({
            eq: (_col: string, val: string) => {
              queriedIds.push(val);
              return {
                maybeSingle: async () => ({ data: null, error: null }),
              };
            },
          }),
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    },
  },
}));

describe("Notification dispatch & portal soft-delete hardening", () => {
  const origSecret = process.env.PUSH_DISPATCH_SECRET;
  const origLovable = process.env.LOVABLE_API_KEY;
  const origResend = process.env.RESEND_API_KEY;

  beforeEach(() => {
    queriedIds.length = 0;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.PUSH_DISPATCH_SECRET;
    else process.env.PUSH_DISPATCH_SECRET = origSecret;

    if (origLovable === undefined) delete process.env.LOVABLE_API_KEY;
    else process.env.LOVABLE_API_KEY = origLovable;

    if (origResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origResend;
  });

  it("validates notification_id consistently (missing, malformed, valid, and whitespace-trimmed) on both push-dispatch and notification-email-dispatch", async () => {
    process.env.PUSH_DISPATCH_SECRET = "dispatch-secret-xyz";
    process.env.LOVABLE_API_KEY = "lovable-test-key";
    process.env.RESEND_API_KEY = "resend-test-key";

    const [{ Route: emailRoute }, { Route: pushRoute }] = await Promise.all([
      import("@/routes/api/public/notification-email-dispatch"),
      import("@/routes/api/public/push-dispatch"),
    ]);
    const emailPost = (emailRoute as any).options.server.handlers.POST;
    const pushPost = (pushRoute as any).options.server.handlers.POST;

    const validUuid = "11111111-1111-4111-8111-111111111111";

    for (const handler of [emailPost, pushPost]) {
      // 1. Missing UUID -> 400
      const missingRes = await handler({
        request: new Request("https://example.test/api/public/dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-xyz", "content-type": "application/json" },
          body: JSON.stringify({}),
        }),
      });
      expect(missingRes.status).toBe(400);

      // 2. Malformed UUID -> 400
      const invalidRes = await handler({
        request: new Request("https://example.test/api/public/dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-xyz", "content-type": "application/json" },
          body: JSON.stringify({ notification_id: "not-a-uuid" }),
        }),
      });
      expect(invalidRes.status).toBe(400);

      // 3. Valid UUID -> passes validation and queries DB with exact UUID
      queriedIds.length = 0;
      const validRes = await handler({
        request: new Request("https://example.test/api/public/dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-xyz", "content-type": "application/json" },
          body: JSON.stringify({ notification_id: validUuid }),
        }),
      });
      expect(validRes.status).toBe(200);
      expect(await validRes.json()).toEqual({ ok: false, error: "not_found" });
      expect(queriedIds).toEqual([validUuid]);

      // 4. Whitespace-padded UUID -> trimmed before validation and passed trimmed to DB query
      queriedIds.length = 0;
      const paddedRes = await handler({
        request: new Request("https://example.test/api/public/dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-xyz", "content-type": "application/json" },
          body: JSON.stringify({ notification_id: `  ${validUuid}\n` }),
        }),
      });
      expect(paddedRes.status).toBe(200);
      expect(await paddedRes.json()).toEqual({ ok: false, error: "not_found" });
      expect(queriedIds).toEqual([validUuid]);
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
