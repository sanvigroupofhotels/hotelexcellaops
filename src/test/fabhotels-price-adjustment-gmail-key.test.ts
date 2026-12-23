import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "../..");

describe("FabHotels Price Adjustment Gmail Sender & Env Key", () => {
  it("uses GOOGLE_MAIL_API_KEY (matching Request Fab Check-In) and sends from hotelexcellavizag@gmail.com", () => {
    const serverSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/fabhotels-price-adjustment-server.ts"),
      "utf8",
    );
    const dialogSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/bookings/fabhotels-price-adjustment-dialog.tsx"),
      "utf8",
    );

    expect(serverSrc).toContain("process.env.GOOGLE_MAIL_API_KEY");
    expect(serverSrc).not.toContain("GMAIL_CONNECTION_API_KEY");
    expect(serverSrc).toContain("FABHOTELS_MANUAL_CHECKIN_FROM");
    expect(serverSrc).toContain("FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL");
    expect(serverSrc).toContain("Gmail credentials (LOVABLE_API_KEY / GOOGLE_MAIL_API_KEY) are not configured.");
    expect(serverSrc).toContain('status: "sent"');
    expect(dialogSrc).toContain("From: <b>{draft.from}</b>");
  });
});
