import { afterEach, describe, expect, it } from "vitest";
import { isNightAuditAuthorized } from "@/lib/night-audit-auth";

describe("Night Audit endpoint dual-auth transition (DEF-RISK-001)", () => {
  const origCron = process.env.LOVABLE_CRON_SECRET;
  const origPub = process.env.SUPABASE_PUBLISHABLE_KEY;

  afterEach(() => {
    if (origCron === undefined) delete process.env.LOVABLE_CRON_SECRET;
    else process.env.LOVABLE_CRON_SECRET = origCron;

    if (origPub === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = origPub;
  });

  it("authorizes valid Bearer LOVABLE_CRON_SECRET", async () => {
    process.env.LOVABLE_CRON_SECRET = "cron-secret-123";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pub-key-123";
    const req = new Request("https://example.test/api/public/night-audit-run", {
      method: "POST",
      headers: { authorization: "Bearer cron-secret-123" },
    });
    await expect(isNightAuditAuthorized(req)).resolves.toBe(true);
  });

  it("retains transitional apikey === SUPABASE_PUBLISHABLE_KEY until external pg_cron cutover", async () => {
    process.env.LOVABLE_CRON_SECRET = "cron-secret-123";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pub-key-123";
    const req = new Request("https://example.test/api/public/night-audit-run", {
      method: "POST",
      headers: { apikey: "pub-key-123" },
    });
    await expect(isNightAuditAuthorized(req)).resolves.toBe(true);
  });

  it("rejects missing, invalid Bearer, or wrong apikey credentials", async () => {
    process.env.LOVABLE_CRON_SECRET = "cron-secret-123";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pub-key-123";

    await expect(
      isNightAuditAuthorized(new Request("https://example.test/api/public/night-audit", { method: "POST" })),
    ).resolves.toBe(false);

    await expect(
      isNightAuditAuthorized(
        new Request("https://example.test/api/public/night-audit", {
          method: "POST",
          headers: { authorization: "Bearer wrong-secret" },
        }),
      ),
    ).resolves.toBe(false);

    await expect(
      isNightAuditAuthorized(
        new Request("https://example.test/api/public/night-audit", {
          method: "POST",
          headers: { apikey: "wrong-key" },
        }),
      ),
    ).resolves.toBe(false);
  });
});
