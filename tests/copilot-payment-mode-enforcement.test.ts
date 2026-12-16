import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  COPILOT_ONLY_UPI_MESSAGE,
  formatCopilotDisallowedModeMessage,
  verifyCopilotPaymentScreenshot,
} from "@/lib/copilot-payment-verification";

const repoRoot = path.resolve(__dirname, "..");

describe("Copilot payment mode role enforcement & screenshot mandate", () => {
  it("shows 'Only UPI can be selected' without mentioning role for UPI-only users", () => {
    expect(formatCopilotDisallowedModeMessage("Cash", ["UPI"])).toBe(COPILOT_ONLY_UPI_MESSAGE);
    expect(formatCopilotDisallowedModeMessage("Card", ["UPI"])).toBe(COPILOT_ONLY_UPI_MESSAGE);
    expect(COPILOT_ONLY_UPI_MESSAGE).toContain("Only UPI can be selected");
    expect(COPILOT_ONLY_UPI_MESSAGE.toLowerCase()).not.toContain("role");
  });

  it("asks Super Admin for a screenshot first and allows bypass only on explicit confirmation", async () => {
    const first = await verifyCopilotPaymentScreenshot({
      paymentMode: "UPI",
      expectedAmount: 2000,
      userEmail: "shobhan.india@gmail.com",
    });
    expect(first.needsScreenshot).toBe(true);
    expect(first.exempt).toBe(true);

    const confirmed = await verifyCopilotPaymentScreenshot({
      paymentMode: "UPI",
      expectedAmount: 2000,
      userEmail: "shobhan.india@gmail.com",
      superAdminConfirmNoScreenshot: true,
    });
    expect(confirmed.verified).toBe(true);
    expect(confirmed.needsScreenshot).toBeUndefined();

    // Non-Super-Admin CANNOT bypass even if flag is passed
    const staffAttempt = await verifyCopilotPaymentScreenshot({
      paymentMode: "UPI",
      expectedAmount: 2000,
      userEmail: "reception@hotelexcella.in",
      superAdminConfirmNoScreenshot: true,
    });
    expect(staffAttempt.verified).toBe(false);
    expect(staffAttempt.needsScreenshot).toBe(true);
  });

  it("lists allowed modes without mentioning role when Reception attempts an unpermitted mode", () => {
    const msg = formatCopilotDisallowedModeMessage("Card", ["Cash", "UPI"]);
    expect(msg).toContain("Card");
    expect(msg).toContain("Cash, UPI");
    expect(msg.toLowerCase()).not.toContain("role");
  });

  it("wires usePaymentModes(collection) into CopilotDrawer and removes hardcoded MODES", () => {
    const drawerSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/copilot/copilot-drawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).not.toContain('const MODES = ["Cash", "UPI", "Card"]');
    expect(drawerSrc).not.toContain('[...MODES, "Bank Transfer"]');
    expect(drawerSrc).toContain('usePaymentModes({ purpose: "collection" })');
    expect(drawerSrc).toContain("AdvanceModeGuardNotice");
    expect(drawerSrc).toContain("Continue without Payment (₹0 Advance)");
    expect(drawerSrc).toContain("advanceModeDisallowed");

    const quickSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/bookings_.quick.tsx"),
      "utf8",
    );
    expect(quickSrc).toContain("Continue without Payment (₹0 Advance)");

    const newSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(newSrc).toContain("Continue without Payment (₹0 Advance)");
  });

  it("passes permittedModes from useCopilotChat and enforces screenshot check on non-cash checkout/payment", () => {
    const hookSrc = fs.readFileSync(
      path.join(repoRoot, "src/hooks/use-copilot-chat.ts"),
      "utf8",
    );
    expect(hookSrc).toContain("permittedModes: permittedPaymentModes");

    const stayOpsSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/copilot-stay-ops.ts"),
      "utf8",
    );
    expect(stayOpsSrc).toContain("skip_screenshot_check: isCashSettle || isSuperAdmin");
    expect(stayOpsSrc).not.toContain("skip_screenshot_check: true");
    expect(stayOpsSrc).not.toContain("opts.userEmail !== undefined");

    const bookingSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/copilot-booking.ts"),
      "utf8",
    );
    expect(bookingSrc).toContain("formatCopilotDisallowedModeMessage(effectiveMode, opts.permittedModes)");
  });
});
