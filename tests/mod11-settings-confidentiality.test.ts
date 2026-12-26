import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Route as PushDispatchRoute } from "@/routes/api/public/push-dispatch";
import { Route as EmailDispatchRoute } from "@/routes/api/public/notification-email-dispatch";

const root = process.cwd();

describe("MOD-11 PR A: Settings confidentiality & dispatch secret isolation", () => {
  it("keeps Drizzle 0096 and Supabase 20261226120000 migrations byte-for-byte identical and registered in _journal.json", () => {
    const drizzleSql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0096_harden_app_settings_confidentiality.sql"),
      "utf8",
    );
    const supabaseSql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261226120000_harden_app_settings_confidentiality.sql"),
      "utf8",
    );
    expect(drizzleSql).toBe(supabaseSql);

    const journal = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: any) => e.tag === "0096_harden_app_settings_confidentiality");
    expect(entry).toMatchObject({ idx: 96, tag: "0096_harden_app_settings_confidentiality" });
  });

  it("isolates dispatch secrets in internal_dispatch_config and scopes app_settings reads by property", () => {
    const sql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0096_harden_app_settings_confidentiality.sql"),
      "utf8",
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.internal_dispatch_config");
    expect(sql).toContain("REVOKE ALL ON TABLE public.internal_dispatch_config FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("DELETE FROM public.app_settings");
    expect(sql).toContain("DROP POLICY IF EXISTS \"Anyone signed in can read settings\" ON public.app_settings");
    expect(sql).toContain("key !~* '(secret|token|password|api_key|private_key)'");
    expect(sql).toContain("public.has_property_access(");
    expect(sql).toContain("public.notifications_dispatch_push()");
    expect(sql).toContain("public.notifications_dispatch_email()");
  });

  it("stores and reads dispatch secrets in internal_dispatch_config instead of app_settings", () => {
    const pushAdminSrc = fs.readFileSync(path.join(root, "src/lib/push-admin.functions.ts"), "utf8");
    expect(pushAdminSrc).toContain('.from("internal_dispatch_config" as any)');
    expect(pushAdminSrc).toContain('.delete()\n      .in("key", ["push_dispatch_secret", "notification_email_dispatch_secret"])');
  });

  it("enforces timing-safe fail-closed x-dispatch-secret checks on push and email dispatch routes", async () => {
    const origPush = process.env.PUSH_DISPATCH_SECRET;
    try {
      const pushPost = (PushDispatchRoute.options as any).server.handlers.POST;
      const emailPost = (EmailDispatchRoute.options as any).server.handlers.POST;

      delete process.env.PUSH_DISPATCH_SECRET;
      expect(
        (await pushPost({ request: new Request("https://example.test/api/public/push-dispatch", { method: "POST" }) })).status,
      ).toBe(401);
      expect(
        (await emailPost({ request: new Request("https://example.test/api/public/notification-email-dispatch", { method: "POST" }) })).status,
      ).toBe(401);

      process.env.PUSH_DISPATCH_SECRET = "qa-test-dispatch-secret";
      expect(
        (
          await pushPost({
            request: new Request("https://example.test/api/public/push-dispatch", {
              method: "POST",
              headers: { "x-dispatch-secret": "wrong-secret" },
            }),
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await emailPost({
            request: new Request("https://example.test/api/public/notification-email-dispatch", {
              method: "POST",
              headers: { "x-dispatch-secret": "wrong-secret" },
            }),
          })
        ).status,
      ).toBe(401);
    } finally {
      if (origPush === undefined) delete process.env.PUSH_DISPATCH_SECRET;
      else process.env.PUSH_DISPATCH_SECRET = origPush;
    }
  });
});
