import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildKitchenKotPushPayload,
  getPushAlertsEnabled,
  PUSH_ALERTS_PREF_KEY,
} from "@/lib/kitchen-alert-prefs";
import { getKdsSoundEnabled } from "@/lib/kds-audio";
import {
  buildMenuPhotoReviewItems,
  classifyMenuUploadFile,
  dedupeExtractedMenuItems,
  normalizeMenuPhotoResponse,
  toMenuItemUpsertPayload,
} from "@/lib/menu-photo-ocr";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Kitchen alerts, My HR hiding & Menu Photo AI import", () => {
  it("1. keeps operational/admin routes hidden from kitchen role in sidebar, includes My HR gated by staff.self_service, and gates /my-hr via staff.self_service", () => {
    const sidebarSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/app-sidebar.tsx"), "utf8");
    const kitchenBlock = sidebarSrc.slice(sidebarSrc.indexOf("if (isKitchen)"), sidebarSrc.indexOf("if (isHousekeeping)"));
    expect(kitchenBlock).not.toContain("/bookings");
    expect(kitchenBlock).not.toContain("/night-audit");
    expect(kitchenBlock).toContain('has("staff.self_service")');
    expect(kitchenBlock).toContain('to: "/my-hr"');

    const myHrSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/my-hr.tsx"), "utf8");
    expect(myHrSrc).toContain('<PermissionGate permission="staff.self_service">');
  });

  it("2. defaults push and chime alerts ON and strips prices from third-party kitchen push payloads", () => {
    expect(PUSH_ALERTS_PREF_KEY).toBe("heos-push-alerts-enabled");
    expect(getPushAlertsEnabled()).toBe(true);
    expect(getKdsSoundEnabled()).toBe(true);

    const payload = buildKitchenKotPushPayload({
      event: "new",
      kotReference: "ORD-101-K1",
      orderReference: "ORD-101",
      roomNumber: "204",
      itemsSummary: "2× Chicken Biryani ₹280, 1× Butter Naan ₹60",
      notes: "Extra spicy (budget ₹500)",
      kitchenType: "third_party",
    });
    expect(payload.title).toContain("Room 204");
    expect(payload.body).toContain("2× Chicken Biryani");
    expect(payload.body).not.toContain("₹");
    expect(payload.body).not.toContain("280");
    expect(payload.body).not.toContain("500");

    const cancelPayload = buildKitchenKotPushPayload({
      event: "cancelled",
      kotReference: "ORD-101-K1",
      orderReference: "ORD-101",
      roomNumber: "204",
      reason: "Guest cancelled ₹340 order",
      kitchenType: "third_party",
    });
    expect(cancelPayload.title).toContain("Cancelled");
    expect(cancelPayload.body).not.toContain("₹");

    const kitchenSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/kitchen.tsx"), "utf8");
    expect(kitchenSrc).toContain("Enable Phone Order Alerts");
    expect(kitchenSrc).toContain("Order Alert Settings");

    const settingsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/settings.general.tsx"), "utf8");
    expect(settingsSrc).toContain("Active Screen Order Chime");
    expect(settingsSrc).toContain("setPushAlertsEnabled(false)");
  });

  it("3. normalizes extracted menu photo items, flags duplicates, and forces third-party pending_review", () => {
    const normalized = normalizeMenuPhotoResponse({
      items: [
        { name: "Chicken Biryani", category: "Biryani", dietary_type: "non_veg", price: "₹240" },
        { name: "Paneer Tikka", category: "Starters", dietary_type: "veg", price: 190 },
        { name: "Chicken Biryani", category: "Biryani", dietary_type: "non_veg", price: 240 }, // dup
        { name: "", category: "Starters", price: 100 }, // blank
        { name: "No Price Item", category: "Starters", price: "abc" }, // invalid price
      ],
    });
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toMatchObject({ name: "Chicken Biryani", price: 240, dietary_type: "non_veg" });

    const review = buildMenuPhotoReviewItems(normalized, [
      { id: "existing-1", name: "paneer tikka", category: "Starters" },
    ]);
    expect(review[0].isDuplicate).toBe(false);
    expect(review[0].selected).toBe(true);
    expect(review[1].isDuplicate).toBe(true);
    expect(review[1].selected).toBe(false);
    expect(review[1].existingId).toBe("existing-1");

    const thirdPartyPayload = toMenuItemUpsertPayload({
      item: review[0],
      propertyId: "hotel-excella",
      kitchenId: "k-vendor-1",
      kitchenName: "Food Magic",
      kitchenType: "third_party",
      isKitchenRole: true,
      sortOrder: 1,
    });
    expect(thirdPartyPayload.vendor_price).toBe(240);
    expect(thirdPartyPayload.guest_price).toBeUndefined();
    expect(thirdPartyPayload.pricing_status).toBe("pending_review");

    const inHousePayload = toMenuItemUpsertPayload({
      item: review[0],
      propertyId: "hotel-excella",
      kitchenId: "k-inhouse-1",
      kitchenName: "In-House Kitchen",
      kitchenType: "in_house",
      isKitchenRole: false,
      sortOrder: 1,
    });
    expect(inHousePayload.guest_price).toBe(240);
    expect(inHousePayload.pricing_status).toBe("approved");
  });

  it("4. supports Upload Menu to Extract label, mixed multi-file classification, and cross-file deduplication", () => {
    expect(classifyMenuUploadFile({ name: "menu-page-1.jpg", type: "image/jpeg" })).toBe("image");
    expect(classifyMenuUploadFile({ name: "food-menu.pdf", type: "application/pdf" })).toBe("pdf");
    expect(classifyMenuUploadFile({ name: "items.docx" })).toBe("docx");
    expect(classifyMenuUploadFile({ name: "legacy.doc" })).toBe("doc");
    expect(classifyMenuUploadFile({ name: "list.txt", type: "text/plain" })).toBe("text");
    expect(classifyMenuUploadFile({ name: "archive.zip", type: "application/zip" })).toBe("unsupported");

    const merged = dedupeExtractedMenuItems([
      { name: "Chicken  Biryani", category: "General", dietary_type: "non_veg", price: 0, description: "" },
      { name: "chicken biryani", category: "Biryani", dietary_type: "non_veg", price: 240, description: "Hyderabadi" },
      { name: "Masala Dosa", category: "Tiffins", dietary_type: "veg", price: 120, description: "" },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ category: "Biryani", price: 240, description: "Hyderabadi" });

    const menuSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/menu.tsx"), "utf8");
    expect(menuSrc).toContain("Upload Menu to Extract");
    expect(menuSrc).not.toContain("Upload Menu Photo");
    expect(menuSrc).toContain("multiple");
    expect(menuSrc).toContain("application/pdf");
    expect(menuSrc).toContain(".docx");
    expect(menuSrc).toContain("existingIdOverride");
    expect(menuSrc).toContain("renderPdfPagesToJpegs");
    expect(menuSrc).toContain("MAX_PDF_FILE_BYTES");
  });
});
