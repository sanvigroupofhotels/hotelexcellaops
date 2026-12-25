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
    expect(fnSrc).toContain('.from("user_roles")');
    expect(fnSrc).toContain('r === "admin" || r === "owner"');
    expect(fnSrc).toContain("min(5");
    expect(fnSrc).toContain('action: "fabhotels_id_name_override"');
  });
});
