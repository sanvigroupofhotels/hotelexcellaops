import { describe, expect, it } from "vitest";
import { foodOrderPhoneError } from "@/lib/food-ordering-validation";

describe("guest food checkout phone validation", () => {
  it("accepts a valid Indian mobile number", () => {
    expect(foodOrderPhoneError("+919876543210")).toBeNull();
  });
  it("accepts a valid international number", () => {
    expect(foodOrderPhoneError("+12025550123")).toBeNull();
  });
  it("rejects an invalid mobile number", () => {
    expect(foodOrderPhoneError("12345")).toBe("Please enter a valid mobile number.");
  });
});