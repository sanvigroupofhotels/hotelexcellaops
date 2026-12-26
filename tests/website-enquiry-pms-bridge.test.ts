import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { publicLeadInputSchema } from "../src/lib/leads.functions";

describe("Website Enquiry to PMS Notification Bridge", () => {
  it("validates Website source_channel enquiries in publicLeadInputSchema", () => {
    const parsed = publicLeadInputSchema.parse({
      guest_name: "Anand Kumar",
      phone: "9876543210",
      email: "anand@example.com",
      check_in: "2026-12-25",
      check_out: "2026-12-27",
      adults: 2,
      children: 1,
      rooms: 1,
      room_type_name: "Oak Room",
      notes: "[Website Enquiry · hotelexcella.in] Early check-in requested",
      source_channel: "Website",
      property_id: "hotel-excella",
    });

    expect(parsed.source_channel).toBe("Website");
    expect(parsed.notes).toContain("[Website Enquiry · hotelexcella.in]");
  });

  it("wires /api/public/website-enquiry to upsertPublicLeadServer with Website attribution", () => {
    const routeSrc = fs.readFileSync(
      path.resolve(__dirname, "../src/routes/api/public/website-enquiry.ts"),
      "utf8",
    );
    expect(routeSrc).toContain('"/api/public/website-enquiry"');
    expect(routeSrc).toContain("upsertPublicLeadServer");
    expect(routeSrc).toContain('source_channel: "Website"');
    expect(routeSrc).toContain("[Website Enquiry · ${sourceLabel}]");
    expect(routeSrc).toContain("resolvePropertyFromHost");

    const leadsSrc = fs.readFileSync(
      path.resolve(__dirname, "../src/lib/leads.functions.ts"),
      "utf8",
    );
    expect(leadsSrc).toContain("emitLeadInAppNotification");
    expect(leadsSrc).toContain("dispatchCrmEmail");
  });
});
