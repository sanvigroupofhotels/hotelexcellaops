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

import {
  FABHOTELS_ACTIVE_VERIFICATION_STATUSES,
  executeCreateVerifiedGuestDocument,
  executeVerifyFabHotelsGuestId,
} from "@/lib/guest-id-verification.functions";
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

  it("enforces FabHotels guest-name verification on Customer Profile uploads (bookingId === null) and skips non-FabHotels customers (DEF-CDX-234)", async () => {
    const dialogSrc = readFileSync(
      resolve(process.cwd(), "src/components/guest-documents-dialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).toContain("(bookingId || customerId) && front && !opts?.overrideWithReason");

    const apiSrc = readFileSync(resolve(process.cwd(), "src/lib/guest-documents-api.ts"), "utf8");
    expect(apiSrc).toContain("(input.bookingId || input.customerId) && input.front");
    expect(apiSrc).toContain("bookingId: input.bookingId ?? null");

    const makeCustomerCtx = (role: "fo_staff" | "owner", customerBookings: any[]) => {
      const inserts: any[] = [];
      const activityInserts: any[] = [];
      const supabase: any = {
        from: (table: string) => {
          if (table === "bookings") {
            let filtered = [...customerBookings];
            const chain: any = {
              select: () => chain,
              eq: (_col: string, _val: string) => chain,
              is: () => chain,
              in: (col: string, vals: string[]) => {
                if (col === "status") {
                  filtered = filtered.filter((b) => vals.includes(b.status));
                }
                return chain;
              },
              order: () => chain,
              then: (res: any) => Promise.resolve({ data: filtered, error: null }).then(res),
            };
            return chain;
          }
          if (table === "user_roles") {
            return { select: () => ({ eq: async () => ({ data: [{ role }], error: null }) }) };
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
                return { select: () => ({ single: async () => ({ data: { id: "doc-cust-1", ...row }, error: null }) }) };
              },
              update: (patch: any) => ({
                eq: () => ({ select: () => ({ single: async () => ({ data: { id: "doc-cust-1", ...patch }, error: null }) }) }),
              }),
              delete: () => ({ eq: async () => ({ error: null }) }),
            };
          }
          return {};
        },
        storage: { from: () => ({ upload: async () => ({ error: null }) }) },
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

    const fabBooking = {
      id: "22222222-2222-4222-8222-222222222222",
      property_id: "hotel-excella",
      guest_name: "Ashish Behura",
      lead_source: "FabHotels",
      source_channel: "OTA",
      booking_reference: "FAB-CUST-1",
      status: "Confirmed",
    };

    const baseProfileUpload = {
      bookingId: null,
      customerId: "33333333-3333-4333-8333-333333333333",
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

    const mismatchVerify = vi.fn(async () => ({
      extracted_name: "Ravi Kumar",
      doc_type_detected: "Aadhaar",
      readable: true,
      is_id_document: true,
      confidence: "high" as const,
      reason: null,
    }));

    const matchVerify = vi.fn(async () => ({
      extracted_name: "Ashish Behura",
      doc_type_detected: "Aadhaar",
      readable: true,
      is_id_document: true,
      confidence: "high" as const,
      reason: null,
    }));

    // 1. Pre-check verifyFabHotelsGuestId with customerId & mismatch -> blocked
    const verifyCtx = makeCustomerCtx("fo_staff", [fabBooking]);
    const preCheck = await executeVerifyFabHotelsGuestId({
      data: { bookingId: null, customerId: baseProfileUpload.customerId, imageData: baseProfileUpload.front.dataUrl },
      context: { supabase: verifyCtx.supabase },
      verifyFn: mismatchVerify,
    });
    expect(preCheck.required).toBe(true);
    expect(preCheck.matched).toBe(false);
    expect(preCheck.message).toBe(FABHOTELS_ID_MISMATCH_MESSAGE);

    // 2. Customer profile upload with mismatched ID & no override -> blocked, no DB insert
    const staffCtx = makeCustomerCtx("fo_staff", [fabBooking]);
    await expect(
      executeCreateVerifiedGuestDocument({
        data: { ...baseProfileUpload, overrideReason: null },
        context: { supabase: staffCtx.supabase, userId: "u-staff" },
        verifyFn: mismatchVerify,
        adminDb: staffCtx.adminDb,
      }),
    ).rejects.toThrow(FABHOTELS_ID_MISMATCH_MESSAGE);
    expect(staffCtx.inserts).toHaveLength(0);

    // 3. Customer profile upload with matching ID -> succeeds
    const matchCtx = makeCustomerCtx("fo_staff", [fabBooking]);
    const matchedDoc = await executeCreateVerifiedGuestDocument({
      data: { ...baseProfileUpload, overrideReason: null },
      context: { supabase: matchCtx.supabase, userId: "u-staff" },
      verifyFn: matchVerify,
      adminDb: matchCtx.adminDb,
    });
    expect(matchedDoc.id).toBe("doc-cust-1");
    expect(matchCtx.inserts).toHaveLength(1);

    // 4. Customer profile upload with Owner audited override -> succeeds & logs audit against FabHotels booking
    const ownerCtx = makeCustomerCtx("owner", [fabBooking]);
    const overriddenDoc = await executeCreateVerifiedGuestDocument({
      data: { ...baseProfileUpload, overrideReason: "Corporate companion check-in verified" },
      context: { supabase: ownerCtx.supabase, userId: "u-owner" },
      verifyFn: mismatchVerify,
      adminDb: ownerCtx.adminDb,
    });
    expect(overriddenDoc.id).toBe("doc-cust-1");
    expect(ownerCtx.activityInserts).toHaveLength(1);
    expect(ownerCtx.activityInserts[0].booking_id).toBe(fabBooking.id);
    expect(ownerCtx.activityInserts[0].action).toBe("fabhotels_id_name_override");

    // 5. Customer with only non-FabHotels bookings -> verification skipped & upload succeeds
    const nonFabCtx = makeCustomerCtx("fo_staff", [
      { ...fabBooking, booking_reference: "HEXB-WALKIN-1", lead_source: "Walk-In", source_channel: "PMS" },
    ]);
    const nonFabCheck = await executeVerifyFabHotelsGuestId({
      data: { bookingId: null, customerId: baseProfileUpload.customerId, imageData: baseProfileUpload.front.dataUrl },
      context: { supabase: nonFabCtx.supabase },
      verifyFn: mismatchVerify,
    });
    expect(nonFabCheck.required).toBe(false);
    expect(nonFabCheck.skipped).toBe(true);
    expect(nonFabCheck.matched).toBe(true);

    const nonFabDoc = await executeCreateVerifiedGuestDocument({
      data: { ...baseProfileUpload, overrideReason: null },
      context: { supabase: nonFabCtx.supabase, userId: "u-staff" },
      verifyFn: mismatchVerify,
      adminDb: nonFabCtx.adminDb,
    });
    expect(nonFabDoc.id).toBe("doc-cust-1");
    expect(nonFabCtx.inserts).toHaveLength(1);

    // 6. Multiple active FabHotels bookings with DIFFERENT guest names -> ambiguous ID cannot bypass
    const fabBooking2 = {
      ...fabBooking,
      id: "44444444-4444-4444-8444-444444444444",
      guest_name: "Ravi Kumar",
      booking_reference: "FAB-CUST-2",
    };
    const multiDiffCtx = makeCustomerCtx("fo_staff", [fabBooking, fabBooking2]);
    const multiDiffPreCheck = await executeVerifyFabHotelsGuestId({
      data: { bookingId: null, customerId: baseProfileUpload.customerId, imageData: baseProfileUpload.front.dataUrl },
      context: { supabase: multiDiffCtx.supabase },
      verifyFn: matchVerify, // matches fabBooking ("Ashish Behura"), mismatches fabBooking2 ("Ravi Kumar")
    });
    expect(multiDiffPreCheck.matched).toBe(false);
    expect(multiDiffPreCheck.reason).toBe("mismatch");
    expect(multiDiffPreCheck.bookingGuestName).toBe("Ashish Behura / Ravi Kumar");
    expect(multiDiffPreCheck.message).toBe(FABHOTELS_ID_MISMATCH_MESSAGE);

    await expect(
      executeCreateVerifiedGuestDocument({
        data: { ...baseProfileUpload, overrideReason: null },
        context: { supabase: multiDiffCtx.supabase, userId: "u-staff" },
        verifyFn: matchVerify,
        adminDb: multiDiffCtx.adminDb,
      }),
    ).rejects.toThrow(FABHOTELS_ID_MISMATCH_MESSAGE);
    expect(multiDiffCtx.inserts).toHaveLength(0);

    // Owner override on ambiguous multi-booking logs audit entry specifically for mismatching booking
    const multiDiffOwnerCtx = makeCustomerCtx("owner", [fabBooking, fabBooking2]);
    const multiDiffOverrideDoc = await executeCreateVerifiedGuestDocument({
      data: { ...baseProfileUpload, overrideReason: "Primary booker ID covers both rooms" },
      context: { supabase: multiDiffOwnerCtx.supabase, userId: "u-owner" },
      verifyFn: matchVerify,
      adminDb: multiDiffOwnerCtx.adminDb,
    });
    expect(multiDiffOverrideDoc.id).toBe("doc-cust-1");
    expect(multiDiffOwnerCtx.activityInserts).toHaveLength(1);
    expect(multiDiffOwnerCtx.activityInserts[0].booking_id).toBe(fabBooking2.id);

    // 7. Multiple active FabHotels bookings with SAME guest name -> matching ID succeeds
    const fabBookingSame = { ...fabBooking2, guest_name: "Ashish Behura" };
    const multiSameCtx = makeCustomerCtx("fo_staff", [fabBooking, fabBookingSame]);
    const multiSameCheck = await executeVerifyFabHotelsGuestId({
      data: { bookingId: null, customerId: baseProfileUpload.customerId, imageData: baseProfileUpload.front.dataUrl },
      context: { supabase: multiSameCtx.supabase },
      verifyFn: matchVerify,
    });
    expect(multiSameCheck.matched).toBe(true);

    // 8. Unauthorized (fo_staff) override attempt on customer profile upload -> rejected, 0 inserts, 0 audit rows
    const staffOverrideCtx = makeCustomerCtx("fo_staff", [fabBooking]);
    await expect(
      executeCreateVerifiedGuestDocument({
        data: { ...baseProfileUpload, overrideReason: "Staff trying to bypass verification" },
        context: { supabase: staffOverrideCtx.supabase, userId: "u-staff" },
        verifyFn: mismatchVerify,
        adminDb: staffOverrideCtx.adminDb,
      }),
    ).rejects.toThrow(/Only Admin or Owner can override/i);
    expect(staffOverrideCtx.inserts).toHaveLength(0);
    expect(staffOverrideCtx.activityInserts).toHaveLength(0);

    // 9. Customer whose only FabHotels bookings are Draft or Stay Completed -> excluded by allowlist
    expect(FABHOTELS_ACTIVE_VERIFICATION_STATUSES).not.toContain("Draft");
    expect(FABHOTELS_ACTIVE_VERIFICATION_STATUSES).not.toContain("Stay Completed");
    const staleFabCtx = makeCustomerCtx("fo_staff", [
      { ...fabBooking, id: "55555555-5555-4555-8555-555555555555", status: "Draft" },
      { ...fabBooking, id: "66666666-6666-4666-8666-666666666666", status: "Stay Completed" },
    ]);
    const staleCheck = await executeVerifyFabHotelsGuestId({
      data: { bookingId: null, customerId: baseProfileUpload.customerId, imageData: baseProfileUpload.front.dataUrl },
      context: { supabase: staleFabCtx.supabase },
      verifyFn: mismatchVerify,
    });
    expect(staleCheck.required).toBe(false);
    expect(staleCheck.skipped).toBe(true);
    expect(staleCheck.matched).toBe(true);

    const staleDoc = await executeCreateVerifiedGuestDocument({
      data: { ...baseProfileUpload, overrideReason: null },
      context: { supabase: staleFabCtx.supabase, userId: "u-staff" },
      verifyFn: mismatchVerify,
      adminDb: staleFabCtx.adminDb,
    });
    expect(staleDoc.id).toBe("doc-cust-1");
    expect(staleFabCtx.inserts).toHaveLength(1);
  });
});
