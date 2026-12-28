import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadBookingEngineAvailability } from "@/lib/booking-engine-availability-core";

const REPO_ROOT = process.cwd();

describe("Booking Engine rate_overrides property_id isolation", () => {
  it("scopes rate_overrides by property_id in loadBookingEngineAvailability", async () => {
    const queriedFilters: Array<{ table: string; eqs: Array<[string, unknown]> }> = [];

    const mockClient = {
      from(table: string) {
        const eqs: Array<[string, unknown]> = [];
        queriedFilters.push({ table, eqs });
        const builder: any = {
          select: () => builder,
          eq: (col: string, val: unknown) => {
            eqs.push([col, val]);
            return builder;
          },
          gte: () => builder,
          gt: () => builder,
          lt: () => builder,
          in: () => builder,
          limit: () => builder,
          maybeSingle: async () => ({
            data: table === "properties" ? { id: "prop-a", name: "Prop A", active: true } : null,
            error: null,
          }),
          then: (resolve: (v: unknown) => void) => {
            if (table === "rooms") {
              resolve({ data: [{ id: "r1", room_type: "Deluxe Room" }], error: null });
              return;
            }
            if (table === "room_rates") {
              resolve({
                data: [{ room_type: "Deluxe Room", default_rate: 2500, weekday_rate: 2500, weekend_rate: 3000 }],
                error: null,
              });
              return;
            }
            if (table === "rate_overrides") {
              const propFilter = eqs.find(([c]) => c === "property_id")?.[1];
              const rows =
                propFilter === "prop-a"
                  ? []
                  : [{ room_type: "Deluxe Room", date: "2026-12-28", rate: 9999 }];
              resolve({ data: rows, error: null });
              return;
            }
            resolve({ data: [], error: null });
          },
        };
        return builder;
      },
    };

    const result = await loadBookingEngineAvailability(
      {
        check_in: "2026-12-28",
        check_out: "2026-12-29",
        property_id: "prop-a",
      },
      mockClient as any,
    );

    const overrideQuery = queriedFilters.find((q) => q.table === "rate_overrides");
    expect(overrideQuery?.eqs).toContainEqual(["property_id", "prop-a"]);
    const deluxe = result.results.find((rt) => rt.type === "Deluxe Room");
    expect(deluxe?.subtotal).toBe(2500);
  });

  it("scopes every rate_overrides query in booking-engine availability and draft mutations by property_id", () => {
    const availSrc = readFileSync(
      path.join(REPO_ROOT, "src/lib/booking-engine-availability-core.ts"),
      "utf8",
    );
    const fnSrc = readFileSync(
      path.join(REPO_ROOT, "src/lib/booking-engine.functions.ts"),
      "utf8",
    );

    const availMatches = availSrc.match(/\.from\("rate_overrides"\)[^\n;]+/g) ?? [];
    const fnMatches = fnSrc.match(/\.from\("rate_overrides"\)[^\n;]+/g) ?? [];
    expect(availMatches.length).toBeGreaterThanOrEqual(1);
    expect(fnMatches.length).toBeGreaterThanOrEqual(2);
    for (const stmt of [...availMatches, ...fnMatches]) {
      expect(stmt).toContain('.eq("property_id", propertyId)');
    }
  });
});
