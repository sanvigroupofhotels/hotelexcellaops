import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FABHOTELS_ID_MISMATCH_MESSAGE,
  matchGuestIdName,
  normalizeNameTokens,
} from "@/lib/guest-id-name-match";
import { normalizeGuestIdOcrResponse } from "@/lib/guest-id-verification.server";
import { isFabHotelsChannelBooking } from "@/lib/fabhotels-rates";

describe("matchGuestIdName", () => {
  it("matches exact names after normalizing case, punctuation, and honorifics", () => {
    expect(normalizeNameTokens("Mr. Shobhan Kumar.")).toEqual(["shobhan", "kumar"]);
    const res = matchGuestIdName("Mr. Shobhan Kumar", "shobhan kumar");
    expect(res.matched).toBe(true);
    expect(res.reason).toBe("exact");
  });

  it("matches partial names and ignores single-letter initials", () => {
    const partial = matchGuestIdName("Shobhan Kumar", "Shobhan");
    expect(partial.matched).toBe(true);
    expect(partial.reason).toBe("partial");

    const initial = matchGuestIdName("K. Ravi Kumar", "Ravi");
    expect(initial.matched).toBe(true);
    expect(initial.reason).toBe("partial");
  });

  it("matches near/transliteration spelling variants", () => {
    const v1 = matchGuestIdName("Shobhan", "Sobhan");
    expect(v1.matched).toBe(true);
    expect(v1.reason).toBe("fuzzy");

    const v2 = matchGuestIdName("Priya", "Pria");
    expect(v2.matched).toBe(true);
    expect(v2.reason).toBe("fuzzy");
  });

  it("rejects genuinely different names", () => {
    expect(matchGuestIdName("Ramesh Kumar", "Suresh Kumar")).toMatchObject({
      matched: false,
      reason: "mismatch",
    });
    expect(matchGuestIdName("Shobhan", "Kiran")).toMatchObject({
      matched: false,
      reason: "mismatch",
    });
    expect(matchGuestIdName("Ananya", "Aditya")).toMatchObject({
      matched: false,
      reason: "mismatch",
    });
    expect(FABHOTELS_ID_MISMATCH_MESSAGE).toBe("ID should be on the name of the guest.");
  });

  it("flags empty or unreadable IDs as unreadable", () => {
    expect(matchGuestIdName("Shobhan Kumar", "")).toMatchObject({
      matched: false,
      reason: "unreadable",
    });
    expect(
      matchGuestIdName("Shobhan Kumar", "Shobhan Kumar", { readable: false }),
    ).toMatchObject({
      matched: false,
      reason: "unreadable",
    });
    expect(
      matchGuestIdName("Shobhan Kumar", "Shobhan Kumar", { isIdDocument: false }),
    ).toMatchObject({
      matched: false,
      reason: "unreadable",
    });
  });

  it("normalizes Gemini OCR JSON responses safely", () => {
    const parsed = normalizeGuestIdOcrResponse(
      '```json\n{"readable":true,"is_id_document":true,"extracted_name":"Sobhan","doc_type_detected":"Aadhaar","confidence":"high","reason":null}\n```',
    );
    expect(parsed).toEqual({
      readable: true,
      is_id_document: true,
      extracted_name: "Sobhan",
      doc_type_detected: "Aadhaar",
      confidence: "high",
      reason: null,
    });
  });
});

import { executeCreateVerifiedGuestDocument } from "@/lib/guest-id-verification.functions";
import { vi } from "vitest";

describe("FabHotels ID verification scoping, Portal enforcement & Admin override", () => {
  it("skips non-FabHotels bookings (Walk-In, Direct, other OTAs)", () => {
    expect(isFabHotelsChannelBooking({ lead_source: "Walk-In", source_channel: "PMS" })).toBe(false);
    expect(isFabHotelsChannelBooking({ lead_source: "Direct", source_channel: "Booking Engine" })).toBe(false);
    expect(isFabHotelsChannelBooking({ lead_source: "MakeMyTrip", source_channel: "OTA" })).toBe(false);
    expect(isFabHotelsChannelBooking({ lead_source: "FabHotels", source_channel: "OTA" })).toBe(true);
  });

  it("enforces server-side front ID verification on Guest Portal without any override path", () => {
    const portalSrc = readFileSync(resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    expect(portalSrc).toContain("isFabHotelsChannelBooking");
    expect(portalSrc).toContain("verifyGuestIdImageWithAI");
    expect(portalSrc).toContain("FABHOTELS_ID_MISMATCH_MESSAGE");
    expect(portalSrc).not.toContain("recordFabHotelsIdOverride");
    expect(portalSrc).not.toContain("fabhotels_id_name_override");
  });

  it("requires fresh server-side Admin/Owner role check and written reason for override", () => {
    const fnSrc = readFileSync(
      resolve(process.cwd(), "src/lib/guest-id-verification.functions.ts"),
      "utf8",
    );
    const apiSrc = readFileSync(resolve(process.cwd(), "src/lib/guest-documents-api.ts"), "utf8");
    expect(fnSrc).toContain('.from("user_roles")');
    expect(fnSrc).toContain('r === "admin" || r === "owner"');
    expect(fnSrc).toContain("min(5");
    expect(fnSrc).toContain('action: "fabhotels_id_name_override"');
    expect(apiSrc).toContain("createVerifiedGuestDocumentFn");
  });

  it("blocks staff caller from bypassing FabHotels front ID verification even with overrideReason", async () => {
    const makeCtx = (role: string) => {
      const inserts: any[] = [];
      const activityInserts: any[] = [];
      const supabase: any = {
        from: (table: string) => {
          if (table === "bookings") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "11111111-1111-4111-8111-111111111111",
                      property_id: "hotel-excella",
                      guest_name: "Ashish Behura",
                      lead_source: "FabHotels",
                      source_channel: "OTA",
                      booking_reference: "HEXB-1",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_roles") {
            return {
              select: () => ({
                eq: async () => ({ data: [{ role }], error: null }),
              }),
            };
          }
          if (table === "profiles") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { display_name: "Owner User", email: "owner@hotel.test" },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "guest_documents") {
            return {
              insert: (row: any) => {
                inserts.push(row);
                return {
                  select: () => ({
                    single: async () => ({ data: { id: "doc-1", ...row }, error: null }),
                  }),
                };
              },
              update: (patch: any) => ({
                eq: () => ({
                  select: () => ({
                    single: async () => ({ data: { id: "doc-1", ...patch }, error: null }),
                  }),
                }),
              }),
              delete: () => ({ eq: async () => ({ error: null }) }),
            };
          }
          return {};
        },
        storage: {
          from: () => ({
            upload: async () => ({ error: null }),
          }),
        },
      };
      const adminDb: any = {
        from: () => ({
          insert: async (row: any) => {
            activityInserts.push(row);
            return { error: null };
          },
        }),
      };
      return { supabase, adminDb, inserts, activityInserts };
    };

    const mismatchVerify = vi.fn(async () => ({
      extracted_name: "Ravi Kumar",
      doc_type_detected: "Aadhaar",
      readable: true,
      is_id_document: true,
      confidence: "high" as const,
      reason: null,
    }));

    const baseData = {
      bookingId: "11111111-1111-4111-8111-111111111111",
      customerId: null,
      docType: "Aadhaar",
      notes: null,
      uploadedByName: "Staff",
      source: "Reception",
      allowMissingFront: false,
      front: {
        dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/",
        contentType: "image/jpeg",
        ext: "jpg",
      },
      back: null,
      selfie: null,
    };

    // 1. Staff without override -> blocked with mismatch message, no insert
    const staffCtx1 = makeCtx("fo_staff");
    await expect(
      executeCreateVerifiedGuestDocument({
        data: { ...baseData, overrideReason: null },
        context: { supabase: staffCtx1.supabase, userId: "u-staff" },
        verifyFn: mismatchVerify,
        adminDb: staffCtx1.adminDb,
      }),
    ).rejects.toThrow("ID should be on the name of the guest.");
    expect(staffCtx1.inserts).toHaveLength(0);

    // 2. Staff attempting to supply an overrideReason -> blocked, no insert
    const staffCtx2 = makeCtx("fo_staff");
    await expect(
      executeCreateVerifiedGuestDocument({
        data: { ...baseData, overrideReason: "Guest is friend of booker" },
        context: { supabase: staffCtx2.supabase, userId: "u-staff" },
        verifyFn: mismatchVerify,
        adminDb: staffCtx2.adminDb,
      }),
    ).rejects.toThrow(/Only Admin or Owner can override/i);
    expect(staffCtx2.inserts).toHaveLength(0);
    expect(staffCtx2.activityInserts).toHaveLength(0);

    // 3. Owner with written overrideReason -> succeeds, logs audit row, creates document
    const ownerCtx = makeCtx("owner");
    const created = await executeCreateVerifiedGuestDocument({
      data: { ...baseData, overrideReason: "Guest confirmed companion check-in with booker" },
      context: { supabase: ownerCtx.supabase, userId: "u-owner" },
      verifyFn: mismatchVerify,
      adminDb: ownerCtx.adminDb,
    });
    expect(created.id).toBe("doc-1");
    expect(ownerCtx.inserts).toHaveLength(1);
    expect(ownerCtx.activityInserts).toHaveLength(1);
    expect(ownerCtx.activityInserts[0].action).toBe("fabhotels_id_name_override");
  });
});
