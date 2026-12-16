import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("Advance attachment UX across Copilot and booking forms", () => {
  it("AdvanceAttachmentDialog renders strict role-specific buttons", () => {
    const src = readRepoFile("src/components/advance-attachment-dialog.tsx");
    expect(src).toContain("Add Attachment");
    expect(src).toContain("Proceed without Attachment");
    expect(src).toContain("Continue without Payment (₹0 Advance)");
    // Super Admin branch only shows Add Attachment + Proceed without Attachment
    const start = src.indexOf("{isSuperAdmin ? (");
    const mid = src.indexOf("onContinueWithoutPayment", start);
    const superAdminBranch = src.slice(start, mid);
    expect(superAdminBranch).toContain("Proceed without Attachment");
    expect(superAdminBranch).not.toContain("Continue without Payment");
  });

  it("Copilot PreviewCard gives Super Admin only Add Attachment and Proceed without Attachment", () => {
    const src = readRepoFile("src/components/copilot/copilot-drawer.tsx");
    const branchStart = src.indexOf("{p.needsPaymentScreenshot || advanceModeDisallowed ? (");
    const branchEnd = src.indexOf("Confirm & Create", branchStart);
    const previewActions = src.slice(branchStart, branchEnd);
    const superAdminStart = previewActions.indexOf("isSuperAdmin ? (");
    const nonSuperAdminStart = previewActions.indexOf("allowZeroAdvanceFallback");
    const superAdminBlock = previewActions.slice(superAdminStart, nonSuperAdminStart);
    const nonSuperAdminBlock = previewActions.slice(nonSuperAdminStart);

    expect(superAdminBlock).toContain("Add Attachment");
    expect(superAdminBlock).toContain("Proceed without Attachment");
    expect(superAdminBlock).not.toContain("Continue without Payment");

    expect(nonSuperAdminBlock).toContain("Continue without Payment (₹0 Advance)");
    expect(nonSuperAdminBlock).not.toContain("Proceed without Attachment");
  });

  it("wires AdvanceAttachmentDialog into New, Quick, and Edit booking routes", () => {
    for (const file of [
      "src/routes/_authenticated/bookings_.new.tsx",
      "src/routes/_authenticated/bookings_.quick.tsx",
      "src/routes/_authenticated/bookings_.$id_.edit.tsx",
    ]) {
      const src = readRepoFile(file);
      expect(src).toContain("AdvanceAttachmentDialog");
      expect(src).toContain("setAdvanceDialogOpen(true)");
    }
  });
});
