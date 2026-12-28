import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildWhatsAppInboxTemplates } from "@/lib/whatsapp-inbox-tools";
import {
  buildKitchenKotWhatsAppLink,
  deriveParentOrderStatusFromKots,
} from "@/lib/food-ordering-core";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Operational Release: FabHotels Actions, Dining KOT Gate & WhatsApp Inbox Links", () => {
  it("places FabHotels check-in buttons above Check-Out and next to Edit, and removes from 3-dots dropdown", () => {
    const src = readRepoFile("src/routes/_authenticated/bookings_.$id.tsx");

    // Removed from 3-dots dropdown
    const dropdownStart = src.indexOf("const moreActionsMenu = (");
    const dropdownEnd = src.indexOf("</DropdownMenuContent>", dropdownStart);
    expect(dropdownStart).toBeGreaterThan(-1);
    expect(dropdownEnd).toBeGreaterThan(dropdownStart);
    const dropdownBlock = src.slice(dropdownStart, dropdownEnd);
    expect(dropdownBlock).not.toContain("Request Manual Check-in");
    expect(dropdownBlock).not.toContain("setManualCheckinOpen");
    expect(dropdownBlock).toContain(">WhatsApp</DropdownMenuLabel>");
    expect(dropdownBlock).toContain(">Email</DropdownMenuLabel>");
    expect(dropdownBlock).toContain(">Booking Operations</DropdownMenuLabel>");
    expect(dropdownBlock.indexOf(">WhatsApp</DropdownMenuLabel>")).toBeLessThan(
      dropdownBlock.indexOf(">Email</DropdownMenuLabel>"),
    );
    expect(dropdownBlock.indexOf(">Email</DropdownMenuLabel>")).toBeLessThan(
      dropdownBlock.indexOf(">Booking Operations</DropdownMenuLabel>"),
    );

    // Top bar button next to Edit
    const editIdx = src.indexOf('<Link to="/bookings/$id/edit"');
    const fabHeaderIdx = src.indexOf("Fab Checkin");
    expect(editIdx).toBeGreaterThan(-1);
    expect(fabHeaderIdx).toBeGreaterThan(editIdx);
    expect(fabHeaderIdx - editIdx).toBeLessThan(900);
    expect(src.slice(editIdx, fabHeaderIdx + 80)).toContain('isFabHotelsBooking(b) && b.status === "Checked-In"');

    // Quick Actions button directly above Check-Out
    const quickBtnIdx = src.indexOf("Request Fab check-in");
    const checkOutIdx = src.indexOf("{canCheckOut && (", quickBtnIdx);
    expect(quickBtnIdx).toBeGreaterThan(-1);
    expect(checkOutIdx).toBeGreaterThan(quickBtnIdx);
    expect(checkOutIdx - quickBtnIdx).toBeLessThan(200);
  });

  it("generates combined UPI + Razorpay Card Link payment instructions in WhatsApp inbox templates", () => {
    const lead = {
      guest_name: "Anand",
      check_in: "2026-12-24",
      check_out: "2026-12-26",
      adults: 2,
      rooms: 1,
      room_type_name: "Oak Room",
      estimated_total: 8000,
    };

    const combined = buildWhatsAppInboxTemplates(lead, null, {
      advanceAmount: 2000,
      upiId: "excella@okicici",
      razorpayLinkUrl: "https://rzp.io/i/abc123",
    })[0].text;
    expect(combined).toContain("Advance to Confirm: ₹2,000");
    expect(combined).toContain("📱 Pay via UPI (Zero extra fee): excella@okicici");
    expect(combined).toContain("💳 Pay via Credit/Debit Card or Net Banking: https://rzp.io/i/abc123");

    const cardOnly = buildWhatsAppInboxTemplates(lead, null, {
      advanceAmount: 2000,
      razorpayLinkUrl: "https://rzp.io/i/onlycard",
    })[0].text;
    expect(cardOnly).toContain("💳 Pay via Credit/Debit Card or Net Banking: https://rzp.io/i/onlycard");
    expect(cardOnly).not.toContain("Pay via UPI");

    const inboxSrc = readRepoFile("src/routes/_authenticated/whatsapp-inbox.tsx");
    expect(inboxSrc).toContain("Generate Payment Link");
    expect(inboxSrc).toContain("createPaymentLink");
    expect(inboxSrc).toContain('kind: "payment_link"');
    expect(inboxSrc).toContain("fromPaymentLinkId");
  });

  it("wires Reception KOT Gate, 4-step stepper, WhatsApp dispatch, and folio auto-post on Delivered", () => {
    const kotSrc = readRepoFile("src/routes/_authenticated/operations.food-orders.tsx");
    expect(kotSrc).toContain("Send to Kitchen (WhatsApp)");
    expect(kotSrc).toContain("Out for Delivery");
    expect(kotSrc).toContain("postFoodOrderToFolio");
    expect(kotSrc).toContain("unacknowledgedCount");

    expect(deriveParentOrderStatusFromKots(["new"])).toBe("new");
    expect(deriveParentOrderStatusFromKots(["preparing"])).toBe("preparing");
    expect(deriveParentOrderStatusFromKots(["ready"])).toBe("ready");
    expect(deriveParentOrderStatusFromKots(["delivered"])).toBe("delivered");

    const waUrl = buildKitchenKotWhatsAppLink("9876543210", "KOT #101 - 2x Masala Dosa");
    expect(waUrl).toContain("https://wa.me/919876543210?text=");
    expect(waUrl).toContain(encodeURIComponent("KOT #101 - 2x Masala Dosa"));
  });
});
