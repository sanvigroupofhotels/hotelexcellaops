import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  formatDishNoteWithSpice,
  parseDishNoteAndSpice,
  sortDiningCategories,
} from "../src/lib/food-ordering-dining";
import { buildRoomFoodQrUrl } from "../src/lib/food-ordering-core";
import { getPublicFoodMenuUrl, isFoodMenuHost } from "../src/lib/property-domain";

describe("In-Room Dining UX Redesign & foodmenu.hotelexcella.in", () => {
  it("sorts categories into logical dining progression", () => {
    const sorted = sortDiningCategories([
      "Cold Beverages",
      "Breads",
      "Biryanis",
      "Soups",
      "Curries",
      "Starters",
      "Sea Food",
      "Tandoor Starters",
      "Rices",
      "Hot Beverages",
      "Sides",
    ]);
    expect(sorted).toEqual([
      "Soups",
      "Starters",
      "Tandoor Starters",
      "Biryanis",
      "Curries",
      "Sea Food",
      "Rices",
      "Breads",
      "Sides",
      "Hot Beverages",
      "Cold Beverages",
    ]);
  });

  it("formats and parses spice preferences with kitchen notes", () => {
    const formatted = formatDishNoteWithSpice("Mild", "No onions");
    expect(formatted).toBe("Spice: Mild · No onions");
    expect(parseDishNoteAndSpice(formatted)).toEqual({ spice: "Mild", note: "No onions" });
    expect(parseDishNoteAndSpice("Extra lemon")).toEqual({ spice: null, note: "Extra lemon" });
  });

  it("routes foodmenu.hotelexcella.in and generates foodmenu URLs for all properties", () => {
    expect(isFoodMenuHost("foodmenu.hotelexcella.in")).toBe(true);
    expect(isFoodMenuHost("foodmenu.thesunriseinn.in")).toBe(true);
    expect(isFoodMenuHost("ops.hotelexcella.in")).toBe(false);

    expect(getPublicFoodMenuUrl("hotel-excella", { room: "201" })).toBe(
      "https://foodmenu.hotelexcella.in?room=201",
    );
    expect(getPublicFoodMenuUrl("hotel-the-sunrise-inn", { room: "102" })).toBe(
      "https://foodmenu.hotelexcella.in?property=hotel-the-sunrise-inn&room=102",
    );
    expect(buildRoomFoodQrUrl("hotel-excella", "201")).toBe("https://foodmenu.hotelexcella.in?room=201");
  });

  it("preserves backend food-ordering invariants and removes repetitive GST/dosa copy", () => {
    const root = path.resolve(__dirname, "../src");
    const orderFoodSrc = fs.readFileSync(path.join(root, "routes/order-food.tsx"), "utf8");
    expect(orderFoodSrc).toContain("getPublicFoodMenuFn");
    expect(orderFoodSrc).toContain("createPublicFoodOrderFn");
    expect(orderFoodSrc).toContain("cancelFoodOrderFn");
    expect(orderFoodSrc).toContain("reconcileCartWithLiveMenu");
    expect(orderFoodSrc).toContain("submitLockRef");
    expect(orderFoodSrc).toContain("getGuestCancelRemainingSeconds");
    expect(orderFoodSrc).not.toContain("dosa");

    const dishCardSrc = fs.readFileSync(
      path.join(root, "components/food-ordering/dining-dish-card.tsx"),
      "utf8",
    );
    expect(dishCardSrc).toContain("+ ADD");
    expect(dishCardSrc).toContain("Customise");
    expect(dishCardSrc).not.toContain("Excl. 5% GST");

    const navSrc = fs.readFileSync(
      path.join(root, "components/food-ordering/dining-category-nav.tsx"),
      "utf8",
    );
    expect(navSrc).toContain("Search biryani, starters, curries, beverages...");
    expect(navSrc).not.toContain("dosa");

    const authSrc = fs.readFileSync(path.join(root, "routes/_authenticated.tsx"), "utf8");
    expect(authSrc).toContain("isFoodMenuHost(hostname)");
  });
});
