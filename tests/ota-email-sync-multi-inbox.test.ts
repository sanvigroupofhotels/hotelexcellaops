import { describe, expect, it } from "vitest";
import { getIntegrationPropertyId } from "@/lib/integrations-api";
import {
  fetchMessagesFromAllInboxes,
  resolveGmailConnectionKeys,
} from "@/lib/ota-email-sync-runner";

describe("Multi-Inbox Gmail OTA Sync", () => {
  it("1. discovers GOOGLE_MAIL_API_KEY and indexed GOOGLE_MAIL_API_KEY_1..10, ignoring undefined slots and duplicates", () => {
    const keys = resolveGmailConnectionKeys({
      GOOGLE_MAIL_API_KEY: "key-primary",
      GOOGLE_MAIL_API_KEY_1: "key-secondary",
      GOOGLE_MAIL_API_KEY_2: undefined,
      GOOGLE_MAIL_API_KEY_3: "   ",
      GOOGLE_MAIL_API_KEY_4: "key-primary", // duplicate ignored
      GOOGLE_MAIL_API_KEY_5: "key-fifth",
    });

    expect(keys).toEqual([
      { key: "key-primary", envVarName: "GOOGLE_MAIL_API_KEY" },
      { key: "key-secondary", envVarName: "GOOGLE_MAIL_API_KEY_1" },
      { key: "key-fifth", envVarName: "GOOGLE_MAIL_API_KEY_5" },
    ]);

    expect(resolveGmailConnectionKeys({})).toEqual([]);
  });

  it("2. binds each discovered message ID to its originating connectionKey and aggregates inbox counts", async () => {
    const keys = [
      { key: "key-primary", envVarName: "GOOGLE_MAIL_API_KEY" },
      { key: "key-secondary", envVarName: "GOOGLE_MAIL_API_KEY_1" },
    ];

    const res = await fetchMessagesFromAllInboxes({
      gatewayKey: "gw-1",
      connectionKeys: keys,
      gmailQuery: 'from:(bookings@fabhotels.com OR support@hotelzify.com) "900611"',
      getProfileFn: async (_gw, ck) =>
        ck === "key-primary" ? "hotelexcellavizag@gmail.com" : "sanvigroupofhotels@gmail.com",
      fetchFn: async (_path, _gw, ck) => {
        if (ck === "key-primary") return { messages: [{ id: "msg-fab-1" }] };
        return { messages: [{ id: "msg-hz-900611" }] };
      },
    });

    expect(res.accounts).toEqual([
      "hotelexcellavizag@gmail.com",
      "sanvigroupofhotels@gmail.com",
    ]);
    expect(res.messages).toEqual([
      { id: "msg-fab-1", connectionKey: "key-primary", accountEmail: "hotelexcellavizag@gmail.com" },
      { id: "msg-hz-900611", connectionKey: "key-secondary", accountEmail: "sanvigroupofhotels@gmail.com" },
    ]);
    expect(res.inboxCounts).toEqual([
      { accountEmail: "hotelexcellavizag@gmail.com", envVarName: "GOOGLE_MAIL_API_KEY", count: 1 },
      { accountEmail: "sanvigroupofhotels@gmail.com", envVarName: "GOOGLE_MAIL_API_KEY_1", count: 1 },
    ]);
    expect(res.allMetadataOnly).toBe(false);
  });

  it("3. deduplicates identical message IDs across inboxes and isolates single-inbox failures", async () => {
    const keys = [
      { key: "key-primary", envVarName: "GOOGLE_MAIL_API_KEY" },
      { key: "key-secondary", envVarName: "GOOGLE_MAIL_API_KEY_1" },
      { key: "key-broken", envVarName: "GOOGLE_MAIL_API_KEY_2" },
    ];

    const res = await fetchMessagesFromAllInboxes({
      gatewayKey: "gw-1",
      connectionKeys: keys,
      gmailQuery: "from:bookings@fabhotels.com newer_than:14d",
      getProfileFn: async (_gw, ck) => {
        if (ck === "key-primary") return "hotelexcellavizag@gmail.com";
        if (ck === "key-secondary") return "sanvigroupofhotels@gmail.com";
        return "broken@gmail.com";
      },
      fetchFn: async (_path, _gw, ck) => {
        if (ck === "key-broken") throw new Error("transient 502 error");
        if (ck === "key-primary") return { messages: [{ id: "shared-id" }, { id: "id-1" }] };
        return { messages: [{ id: "shared-id" }, { id: "id-2" }] };
      },
    });

    expect(res.messages.map((m) => m.id)).toEqual(["shared-id", "id-1", "id-2"]);
    expect(res.messages[0].connectionKey).toBe("key-primary");
    expect(res.inboxErrors).toEqual(["broken@gmail.com: transient 502 error"]);
    expect(res.allMetadataOnly).toBe(false);
  });

  it("4. maintains backward compatibility when only a single GOOGLE_MAIL_API_KEY is defined", async () => {
    const keys = resolveGmailConnectionKeys({ GOOGLE_MAIL_API_KEY: "only-key" });
    expect(keys).toEqual([{ key: "only-key", envVarName: "GOOGLE_MAIL_API_KEY" }]);

    const res = await fetchMessagesFromAllInboxes({
      gatewayKey: "gw-1",
      connectionKeys: keys,
      gmailQuery: "from:bookings@fabhotels.com newer_than:14d",
      getProfileFn: async () => "hotelexcellavizag@gmail.com",
      fetchFn: async () => ({ messages: [{ id: "single-1" }] }),
    });

    expect(res.accounts).toEqual(["hotelexcellavizag@gmail.com"]);
    expect(res.messages).toEqual([
      { id: "single-1", connectionKey: "only-key", accountEmail: "hotelexcellavizag@gmail.com" },
    ]);
  });

  it("5. scopes to the matching inbox when targetInboxEmail matches a connected Gmail account", async () => {
    const keys = [
      { key: "key-excella", envVarName: "GOOGLE_MAIL_API_KEY" },
      { key: "key-sunrise", envVarName: "GOOGLE_MAIL_API_KEY_1" },
    ];
    const queriedKeys: string[] = [];

    const res = await fetchMessagesFromAllInboxes({
      gatewayKey: "gw-1",
      connectionKeys: keys,
      gmailQuery: "from:bookings@fabhotels.com newer_than:14d",
      targetInboxEmail: "sunriseinwiseag@gmail.com",
      getProfileFn: async (_gw, ck) =>
        ck === "key-excella" ? "hotelexcellavizag@gmail.com" : "sunriseinwiseag@gmail.com",
      fetchFn: async (_path, _gw, ck) => {
        queriedKeys.push(ck);
        return { messages: [{ id: `msg-${ck}` }] };
      },
    });

    expect(queriedKeys).toEqual(["key-sunrise"]);
    expect(res.matchedTargetInbox).toBe(true);
    expect(res.accounts).toEqual(["sunriseinwiseag@gmail.com"]);
    expect(res.messages).toEqual([
      { id: "msg-key-sunrise", connectionKey: "key-sunrise", accountEmail: "sunriseinwiseag@gmail.com" },
    ]);
  });

  it("6. filters by recipient/deliveredto when targetInboxEmail is not directly connected (forwarded mail)", async () => {
    const keys = [{ key: "key-excella", envVarName: "GOOGLE_MAIL_API_KEY" }];
    let capturedPath = "";

    const res = await fetchMessagesFromAllInboxes({
      gatewayKey: "gw-1",
      connectionKeys: keys,
      gmailQuery: "from:bookings@fabhotels.com newer_than:14d",
      targetInboxEmail: "sunriseinwiseag@gmail.com",
      getProfileFn: async () => "hotelexcellavizag@gmail.com",
      fetchFn: async (path) => {
        capturedPath = path;
        return { messages: [] };
      },
    });

    expect(res.matchedTargetInbox).toBe(false);
    expect(decodeURIComponent(capturedPath)).toContain("(to:sunriseinwiseag@gmail.com OR deliveredto:sunriseinwiseag@gmail.com)");
  });

  it("7. resolves integration property_id from config with safe fallback", () => {
    expect(getIntegrationPropertyId({ config: { property_id: "the-sunrise-inn" } })).toBe("the-sunrise-inn");
    expect(getIntegrationPropertyId({ config: {} })).toBe("hotel-excella");
  });
});
