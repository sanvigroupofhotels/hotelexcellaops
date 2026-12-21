import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_FACE_MODEL_URL } from "@/lib/face-recognition";
import {
  autoPostCheckedInOrderToFolioServer,
  findOverlappingNameToken,
} from "@/lib/food-ordering-server";

describe("Open Codex & PR Review Findings Resolution", () => {
  it("PR #88: check-in-flow invalidates in-flight evaluation via opEpochRef on reset/cancel", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/check-in-flow.tsx"),
      "utf8",
    );
    expect(src).toContain("opEpochRef");
    expect(src).toContain("if (activeEpoch !== opEpochRef.current) return");
  });

  it("PR #93: kitchen.tsx does not block kitchen users without assigned_kitchen_id", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/kitchen.tsx"),
      "utf8",
    );
    expect(src).toContain("const kitchenReady = !roleLoading && (!isKitchen || !kitchenIdLoading);");
    expect(src).not.toContain("Boolean(assignedKitchenId)");
  });

  it("PR #107: face-recognition pins CDN model URL to bundled version", () => {
    expect(DEFAULT_FACE_MODEL_URL).toContain("@vladmandic/face-api@1.7.15/model");
  });

  it("PR #108: WhatsAppPitchButton is split into its own module and imported directly by sidebar", () => {
    const btnSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/whatsapp-pitch-button.tsx"),
      "utf8",
    );
    expect(btnSrc).toContain("export function WhatsAppPitchButton");
    expect(btnSrc).not.toContain("WhatsAppPitchDialog");

    const sidebarSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/app-sidebar.tsx"),
      "utf8",
    );
    expect(sidebarSrc).toContain('@/components/whatsapp-pitch-button"');
  });

  it("PR #71: DOCX extractor parses Central Directory for streaming ZIP data descriptors", () => {
    const menuSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/menu.tsx"),
      "utf8",
    );
    expect(menuSrc).toContain("0x06054b50");
    expect(menuSrc).toContain("0x02014b50");
  });

  it("PR #125: bookings_.new.tsx disables Save while quote items are still loading", () => {
    const newSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(newSrc).toContain("qItemsLoading");
    expect(newSrc).toContain("quoteLoadingPending");
    expect(newSrc).toContain("Loading quote items");
  });

  it("PR #123: food-order matching rejects common-surname-only overlap and compensates orphaned folio charges", async () => {
    // Common surname only with different first names should NOT match
    expect(findOverlappingNameToken("Rahul Kumar", "Amit Kumar")).toBeNull();
    expect(findOverlappingNameToken("Priya Sharma", "Neha Sharma")).toBeNull();
    // Legitimate first-name or multi-token matches still succeed
    expect(findOverlappingNameToken("Rahul Kumar", "Rahul")).toBe("rahul");
    expect(findOverlappingNameToken("Rahul Kumar", "Rahul Sharma")).toBe("rahul");

    // Folio transfer compensates (deletes inserted booking_charge) if food_orders update fails
    const deletedChargeIds: string[] = [];
    const mockDb = {
      from(table: string) {
        if (table === "booking_charges") {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: { id: "chg-orphan-1" }, error: null }),
              }),
            }),
            delete: () => ({
              eq: async (_col: string, id: string) => {
                deletedChargeIds.push(id);
                return { error: null };
              },
            }),
          };
        }
        return {
          update: () => ({
            eq: () => ({
              select: () => ({
                single: async () => ({ data: null, error: { message: "Update failed" } }),
              }),
            }),
          }),
        };
      },
    };

    await expect(
      autoPostCheckedInOrderToFolioServer(
        mockDb,
        {
          id: "ord-1",
          order_reference: "FO-1",
          total: 500,
          subtotal: 476,
          taxes: 24,
          tax_rate: 0.05,
          room_number: "101",
          folio_charge_id: null,
        } as any,
        { bookingId: "bk-1", bookingUserId: "user-1" },
      ),
    ).rejects.toThrow("Update failed");

    expect(deletedChargeIds).toEqual(["chg-orphan-1"]);
  });

  it("PR #124: zero-value booking DB guard migration exists", () => {
    const sql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/20261221193000_enforce_zero_value_booking_guard.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("trg_enforce_zero_value_booking_guard");
    expect(sql).toContain("enforce_zero_value_booking_guard");
  });
});
