import { afterEach, describe, expect, it } from "vitest";
import { isNightAuditAuthorized } from "@/lib/night-audit-auth";

describe("Night Audit endpoint dual-auth transition (DEF-RISK-001)", () => {
  const origCron = process.env.LOVABLE_CRON_SECRET;
  const origCronPrev = process.env.LOVABLE_CRON_SECRET_PREVIOUS;
  const origPub = process.env.SUPABASE_PUBLISHABLE_KEY;

  afterEach(() => {
    if (origCron === undefined) delete process.env.LOVABLE_CRON_SECRET;
    else process.env.LOVABLE_CRON_SECRET = origCron;

    if (origCronPrev === undefined) delete process.env.LOVABLE_CRON_SECRET_PREVIOUS;
    else process.env.LOVABLE_CRON_SECRET_PREVIOUS = origCronPrev;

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

  it("rejects legacy apikey-only requests after pg_cron Bearer cutover", async () => {
    process.env.LOVABLE_CRON_SECRET = "cron-secret-123";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pub-key-123";
    const req = new Request("https://example.test/api/public/night-audit-run", {
      method: "POST",
      headers: { apikey: "pub-key-123" },
    });
    await expect(isNightAuditAuthorized(req)).resolves.toBe(false);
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

  it("supports LOVABLE_CRON_SECRET_PREVIOUS rotation and rejects malformed headers or unset secrets", async () => {
    process.env.LOVABLE_CRON_SECRET = "new-secret-456";
    process.env.LOVABLE_CRON_SECRET_PREVIOUS = "old-secret-123";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pub-key-123";

    await expect(
      isNightAuditAuthorized(
        new Request("https://example.test/api/public/night-audit-run", {
          method: "POST",
          headers: { authorization: "Bearer old-secret-123" },
        }),
      ),
    ).resolves.toBe(true);

    for (const authHeader of ["Basic dXNlcjpwYXNz", "Bearer ", "Bearer a, b"]) {
      await expect(
        isNightAuditAuthorized(
          new Request("https://example.test/api/public/night-audit-run", {
            method: "POST",
            headers: { authorization: authHeader },
          }),
        ),
      ).resolves.toBe(false);
    }

    delete process.env.LOVABLE_CRON_SECRET;
    delete process.env.LOVABLE_CRON_SECRET_PREVIOUS;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    await expect(
      isNightAuditAuthorized(
        new Request("https://example.test/api/public/night-audit", {
          method: "POST",
          headers: { authorization: "Bearer ", apikey: "" },
        }),
      ),
    ).resolves.toBe(false);
  });

  it("returns HTTP 401 from both Night Audit route handlers when unauthorized", async () => {
    process.env.LOVABLE_CRON_SECRET = "cron-secret-123";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pub-key-123";

    const [{ Route: statusRoute }, { Route: runRoute }] = await Promise.all([
      import("@/routes/api/public/night-audit"),
      import("@/routes/api/public/night-audit-run"),
    ]);

    const statusHandler = (statusRoute as any).options.server.handlers.POST;
    const runHandler = (runRoute as any).options.server.handlers.POST;

    const statusRes = await statusHandler({
      request: new Request("https://example.test/api/public/night-audit", { method: "POST" }),
    });
    expect(statusRes.status).toBe(401);

    const runRes = await runHandler({
      request: new Request("https://example.test/api/public/night-audit-run", {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
      }),
    });
    expect(runRes.status).toBe(401);

    const runApikeyRes = await runHandler({
      request: new Request("https://example.test/api/public/night-audit-run", {
        method: "POST",
        headers: { apikey: "pub-key-123" },
      }),
    });
    expect(runApikeyRes.status).toBe(401);
  });
});
