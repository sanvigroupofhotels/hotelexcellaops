import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPostStayFollowupMessage,
  canTransitionPostStayFollowup,
} from "@/lib/post-stay-followups-core";
import { ensurePostStayFollowupDraftServer } from "@/lib/post-stay-followups.functions";

const root = resolve(process.cwd());

describe("Part B — Post-Stay Follow-Up Drafts", () => {
  it("builds property-isolated messages with property-scoped /review URL", () => {
    const excellaMsg = buildPostStayFollowupMessage({
      guestName: "Anil",
      propertyId: "hotel-excella",
      bookingReference: "HEXB-101",
    });
    expect(excellaMsg).toContain("Hotel Excella");
    expect(excellaMsg).toContain("https://guest.hotelexcella.in/review?property=hotel-excella");
    expect(excellaMsg).not.toContain("Sunrise Inn");

    const sunriseMsg = buildPostStayFollowupMessage({
      guestName: "Meera",
      propertyId: "hotel-the-sunrise-inn",
      bookingReference: "TSIB-202",
    });
    expect(sunriseMsg).toContain("The Sunrise Inn");
    expect(sunriseMsg).toContain("https://guest.hotelexcella.in/review?property=hotel-the-sunrise-inn");
    expect(sunriseMsg).not.toContain("Hotel Excella");
    expect(sunriseMsg).not.toContain("property=hotel-excella");
  });

  it("enforces status transitions and blocks transitions out of Sent", () => {
    expect(canTransitionPostStayFollowup("Pending Approval", "Approved")).toBe(true);
    expect(canTransitionPostStayFollowup("Pending Approval", "Dismissed")).toBe(true);
    expect(canTransitionPostStayFollowup("Approved", "Sent")).toBe(true);
    expect(canTransitionPostStayFollowup("Dismissed", "Approved")).toBe(true);
    expect(canTransitionPostStayFollowup("Sent", "Pending Approval")).toBe(false);
    expect(canTransitionPostStayFollowup("Sent", "Approved")).toBe(false);
    expect(canTransitionPostStayFollowup("Sent", "Dismissed")).toBe(false);
  });

  it("creates one idempotent Pending Approval draft per booking without overwriting on retries", async () => {
    const storedFollowups: any[] = [];
    const bookings = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        property_id: "hotel-the-sunrise-inn",
        booking_reference: "TSIB-900",
        customer_id: "22222222-2222-4222-8222-222222222222",
        guest_name: "Priya",
        status: "Checked-Out",
      },
    ];

    const mockAdmin: any = {
      from: (table: string) => {
        if (table === "bookings") {
          let targetId = "";
          const chain: any = {
            select: () => chain,
            eq: (_col: string, val: string) => {
              targetId = val;
              return chain;
            },
            maybeSingle: async () => ({
              data: bookings.find((b) => b.id === targetId) ?? null,
              error: null,
            }),
          };
          return chain;
        }
        if (table === "post_stay_followups") {
          const filters: Record<string, string> = {};
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: string) => {
              filters[col] = val;
              return chain;
            },
            maybeSingle: async () => ({
              data:
                storedFollowups.find(
                  (r) =>
                    (!filters.property_id || r.property_id === filters.property_id) &&
                    (!filters.booking_id || r.booking_id === filters.booking_id),
                ) ?? null,
              error: null,
            }),
            upsert: (row: any) => ({
              select: () => ({
                maybeSingle: async () => {
                  const dup = storedFollowups.find(
                    (r) => r.property_id === row.property_id && r.booking_id === row.booking_id,
                  );
                  if (dup) return { data: null, error: null };
                  const created = { id: "33333333-3333-4333-8333-333333333333", ...row };
                  storedFollowups.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
          };
          return chain;
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const first = await ensurePostStayFollowupDraftServer(
      mockAdmin,
      "11111111-1111-4111-8111-111111111111",
    );
    expect(first.created).toBe(true);
    expect(first.row?.status).toBe("Pending Approval");
    expect(first.row?.property_id).toBe("hotel-the-sunrise-inn");
    expect(first.row?.message_text).toContain("review?property=hotel-the-sunrise-inn");

    // Simulate staff editing draft message before retry
    storedFollowups[0].message_text = "Edited custom note";
    const second = await ensurePostStayFollowupDraftServer(
      mockAdmin,
      "11111111-1111-4111-8111-111111111111",
    );
    expect(second.created).toBe(false);
    expect(second.reason).toBe("already_exists");
    expect(storedFollowups).toHaveLength(1);
    expect(storedFollowups[0].message_text).toBe("Edited custom note");
  });

  it("keeps 0104_post_stay_followups SQL byte-identical with explicit GRANTs, RLS, and nullable booking_id", () => {
    const drizzleSql = readFileSync(
      resolve(root, "drizzle/migrations/0104_post_stay_followups.sql"),
      "utf8",
    );
    const supabaseSql = readFileSync(
      resolve(root, "supabase/migrations/20261228100000_post_stay_followups.sql"),
      "utf8",
    );
    expect(drizzleSql).toBe(supabaseSql);
    expect(drizzleSql).toContain("booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL");
    expect(drizzleSql).toContain("booking_reference text NOT NULL");
    expect(drizzleSql).toContain("customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE");
    expect(drizzleSql).toContain("REVOKE ALL ON TABLE public.post_stay_followups FROM anon;");
    expect(drizzleSql).toContain("GRANT SELECT, INSERT, UPDATE ON TABLE public.post_stay_followups TO authenticated;");
    expect(drizzleSql).toContain("GRANT ALL ON TABLE public.post_stay_followups TO service_role;");
    expect(drizzleSql).toContain("public.has_property_access(property_id)");

    const uiSrc = readFileSync(
      resolve(root, "src/components/customer-post-stay-followups.tsx"),
      "utf8",
    );
    expect(uiSrc).toContain("(Archived stay)");
  });

  it("rejects follow-up draft creation when booking is not Checked-Out or Stay Completed", async () => {
    for (const status of ["Confirmed", "Checked-In", "Cancelled", "No-Show"]) {
      let postStayTableTouched = false;
      const mockAdmin: any = {
        from: (table: string) => {
          if (table === "bookings") {
            const chain: any = {
              select: () => chain,
              eq: () => chain,
              maybeSingle: async () => ({
                data: {
                  id: "11111111-1111-4111-8111-111111111199",
                  property_id: "hotel-excella",
                  booking_reference: "HEXB-999",
                  customer_id: "22222222-2222-4222-8222-222222222299",
                  guest_name: "Rohan",
                  status,
                },
                error: null,
              }),
            };
            return chain;
          }
          if (table === "post_stay_followups") {
            postStayTableTouched = true;
          }
          throw new Error(`Unexpected table ${table}`);
        },
      };

      const res = await ensurePostStayFollowupDraftServer(
        mockAdmin,
        "11111111-1111-4111-8111-111111111199",
      );
      expect(res).toEqual({ created: false, reason: "not_checked_out" });
      expect(postStayTableTouched).toBe(false);
    }
  });
});
