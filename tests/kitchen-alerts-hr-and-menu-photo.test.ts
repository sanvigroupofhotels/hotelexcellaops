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
  normalizeMenuPhotoResponse,
  toMenuItemUpsertPayload,
} from "@/lib/menu-photo-ocr";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Kitchen alerts, My HR hiding & Menu Photo AI import", () => {
  it("1. hides My HR & Payslips from kitchen role in sidebar and redirects direct /my-hr access", () => {
    const sidebarSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/app-sidebar.tsx"), "utf8");
    const kitchenBlock = sidebarSrc.slice(sidebarSrc.indexOf("if (isKitchen)"), sidebarSrc.indexOf("if (isHousekeeping)"));
    expect(kitchenBlock).not.toContain("/my-hr");
    expect(kitchenBlock).not.toContain("My HR & Payslips");

    const myHrSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/my-hr.tsx"), "utf8");
    expect(myHrSrc).toContain("if (isKitchen) return <Navigate to=\"/kitchen\" />;");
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
});
