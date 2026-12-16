import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  COPILOT_ONLY_UPI_MESSAGE,
  formatCopilotDisallowedModeMessage,
} from "@/lib/copilot-payment-verification";

const repoRoot = path.resolve(__dirname, "..");

describe("Copilot payment mode role enforcement & screenshot mandate", () => {
  it("shows 'Only UPI is accepted' when Cash/other mode is attempted by UPI-only roles (Owner/Admin)", () => {
    expect(formatCopilotDisallowedModeMessage("Cash", ["UPI"])).toBe(COPILOT_ONLY_UPI_MESSAGE);
    expect(formatCopilotDisallowedModeMessage("Card", ["UPI"])).toBe(COPILOT_ONLY_UPI_MESSAGE);
  });

  it("lists allowed modes when Reception attempts an unpermitted mode like Card", () => {
    const msg = formatCopilotDisallowedModeMessage("Card", ["Cash", "UPI"]);
    expect(msg).toContain("Card");
    expect(msg).toContain("Cash, UPI");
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
