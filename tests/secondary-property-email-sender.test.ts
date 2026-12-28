import { describe, expect, it } from "vitest";
import { executeSetNotificationEmailRecipients } from "@/lib/push-admin.functions";
import { DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID } from "@/lib/property-domain";

function makeAdminDb(existingSettings: Record<string, unknown> = {}) {
  const upserts: Array<{ key: string; value: unknown }> = [];
  const deletes: string[] = [];
  const db = {
    from: (table: string) => {
      if (table !== "app_settings") throw new Error(`Unexpected table ${table}`);
      return {
        select: () => ({
          eq: (_col: string, key: string) => ({
            maybeSingle: async () => ({
              data: key in existingSettings ? { value: existingSettings[key] } : null,
              error: null,
            }),
          }),
        }),
        upsert: async (rows: Array<{ key: string; value: unknown }>) => {
          upserts.push(...rows);
          return { error: null };
        },
        delete: () => ({
          eq: async (_col: string, key: string) => {
            deletes.push(key);
            return { error: null };
          },
        }),
      };
    },
  };
  return { db, upserts, deletes };
}

describe("Secondary-property notification_email_from configuration & validation", () => {
  it("rejects saving recipients for a secondary property when no senderFrom exists", async () => {
    const { db, upserts } = makeAdminDb({});
    await expect(
      executeSetNotificationEmailRecipients(db, {
        recipients: ["ops@sunrise.test"],
        propertyId: SUNRISE_INN_PROPERTY_ID,
      }),
    ).rejects.toThrow(/configure a sender email \(From\) for this secondary property/i);
    expect(upserts).toHaveLength(0);
  });

  it("persists property-scoped recipients and notification_email_from when senderFrom is provided", async () => {
    const { db, upserts } = makeAdminDb({});
    const res = await executeSetNotificationEmailRecipients(db, {
      recipients: ["ops@sunrise.test"],
      propertyId: SUNRISE_INN_PROPERTY_ID,
      senderFrom: "Sunrise Inn <noreply@sunrise.test>",
    });
    expect(res).toEqual({
      ok: true,
      recipients: ["ops@sunrise.test"],
      propertyId: SUNRISE_INN_PROPERTY_ID,
      key: `notification_email_recipients:${SUNRISE_INN_PROPERTY_ID}`,
      senderFrom: "Sunrise Inn <noreply@sunrise.test>",
    });
    expect(upserts).toEqual([
      { key: `notification_email_recipients:${SUNRISE_INN_PROPERTY_ID}`, value: ["ops@sunrise.test"] },
      { key: `notification_email_from:${SUNRISE_INN_PROPERTY_ID}`, value: "Sunrise Inn <noreply@sunrise.test>" },
    ]);
  });

  it("allows saving secondary-property recipients when notification_email_from is already configured", async () => {
    const { db, upserts } = makeAdminDb({
      [`notification_email_from:${SUNRISE_INN_PROPERTY_ID}`]: "Sunrise Inn <noreply@sunrise.test>",
    });
    const res = await executeSetNotificationEmailRecipients(db, {
      recipients: ["mgr@sunrise.test"],
      propertyId: SUNRISE_INN_PROPERTY_ID,
    });
    expect(res.ok).toBe(true);
    expect(upserts).toEqual([
      { key: `notification_email_recipients:${SUNRISE_INN_PROPERTY_ID}`, value: ["mgr@sunrise.test"] },
    ]);
  });

  it("rejects malformed senderFrom (including trailing tokens) and allows default property without explicit senderFrom", async () => {
    const { db } = makeAdminDb({});
    for (const badSender of [
      "not-an-email",
      "ops@domain.com extra",
      "Sunrise Inn <ops@domain.com> trailing",
      "Sunrise Inn <not-an-email>",
    ]) {
      await expect(
        executeSetNotificationEmailRecipients(db, {
          recipients: ["ops@excella.test"],
          propertyId: SUNRISE_INN_PROPERTY_ID,
          senderFrom: badSender,
        }),
      ).rejects.toThrow(/valid email address/i);
    }

    const { db: defaultDb, upserts: defaultUpserts, deletes: defaultDeletes } = makeAdminDb({
      notification_email_from: "Excella <ops@excella.test>",
    });
    const defaultRes = await executeSetNotificationEmailRecipients(defaultDb, {
      recipients: ["ops@excella.test"],
      propertyId: DEFAULT_PROPERTY_ID,
    });
    expect(defaultRes.ok).toBe(true);
    expect(defaultUpserts).toEqual([
      { key: "notification_email_recipients", value: ["ops@excella.test"] },
    ]);
    expect(defaultDeletes).toEqual([]);

    const clearedRes = await executeSetNotificationEmailRecipients(defaultDb, {
      recipients: ["ops@excella.test"],
      propertyId: DEFAULT_PROPERTY_ID,
      senderFrom: "",
    });
    expect(clearedRes.ok).toBe(true);
    expect(defaultDeletes).toEqual(["notification_email_from"]);

    const { db: secDb } = makeAdminDb({
      [`notification_email_from:${SUNRISE_INN_PROPERTY_ID}`]: "Sunrise Inn <noreply@sunrise.test>",
    });
    await expect(
      executeSetNotificationEmailRecipients(secDb, {
        recipients: ["ops@sunrise.test"],
        propertyId: SUNRISE_INN_PROPERTY_ID,
        senderFrom: "",
      }),
    ).rejects.toThrow(/configure a sender email \(From\)/i);
  });
});
