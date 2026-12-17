import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRoomQrUrl } from "@/components/service-desk/room-qr-placard";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("Batch Printable Room QR Placards", () => {
  it("constructs property-scoped roomToken QR URLs", () => {
    const excellaUrl = buildRoomQrUrl("hotel-excella", "11111111-1111-4111-8111-111111111111");
    expect(excellaUrl).toContain("/portal?roomToken=11111111-1111-4111-8111-111111111111");

    const sunriseUrl = buildRoomQrUrl("hotel-the-sunrise-inn", "22222222-2222-4222-8222-222222222222");
    expect(sunriseUrl).toContain("/portal?roomToken=22222222-2222-4222-8222-222222222222");
  });

  it("renders bilingual tagline, QRCodeSVG, property scoping, and @media print rules", () => {
    const src = readRepoFile("src/components/service-desk/room-qr-placard.tsx");
    expect(src).toContain("QRCodeSVG");
    expect(src).toContain("Scan for Room Service &amp; Housekeeping");
    expect(src).toContain("త్వరిత గది సేవలకు స్కాన్ చేయండి");
    expect(src).toContain("r.property_id === propertyId");
    expect(src).toContain("@media print");
    expect(src).toContain("qr-placards-print-root");
    expect(src).toContain("break-inside: avoid");
  });

  it("exposes Print QR Placards from both Service Desk and Room Master", () => {
    const sdSrc = readRepoFile("src/routes/_authenticated/operations.service-desk.tsx");
    expect(sdSrc).toContain("RoomQrPlacardsModal");
    expect(sdSrc).toContain("Print QR Placards");

    const roomsSrc = readRepoFile("src/routes/_authenticated/rooms.tsx");
    expect(roomsSrc).toContain("RoomQrPlacardsModal");
    expect(roomsSrc).toContain("Print QR Placards");
  });
});
