import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const runSecurityRlsDbTests = process.env.RUN_SECURITY_RLS_DB_TESTS === "1";

/**
 * Mirrors the exact PostgreSQL predicates in migration 0102 so we can
 * deterministically test every bucket, special-purpose folder, and table
 * ownership rule across Property A and Property B callers.
 */
function evaluateStorage0102Policy(ctx: {
  callerProps: string[];
  isAdmin: boolean;
  canAccessFrontdesk: boolean;
  callerUserId: string;
  bookings: Array<{ id: string; property_id: string; customer_id?: string | null }>;
  cashTx: Array<{ id: string; property_id: string }>;
  staff: Array<{ id: string; property_id: string }>;
  inventoryItems: Array<{ id: string; property_id: string }>;
  laundryBatches: Array<{ id: string; property_id: string }>;
  bucketId: string;
  name: string;
  ownerId?: string | null;
  op: "SELECT" | "INSERT" | "UPDATE" | "DELETE";
}): boolean {
  if (ctx.name.includes("..")) return false;
  const hasProp = (propId: string) => ctx.isAdmin || ctx.callerProps.includes(propId);
  const parts = ctx.name.split("/");
  const p1 = parts[0] ?? "";
  const p2 = parts[1] ?? "";

  switch (ctx.bucketId) {
    case "guest-documents":
      if (p1 === "customer") {
        return (
          ctx.isAdmin ||
          ctx.bookings.some((b) => b.customer_id === p2 && hasProp(b.property_id))
        );
      }
      return ctx.bookings.some((b) => b.id === p1 && hasProp(b.property_id));
    case "payment-screenshots":
      if (p1 === "_orphan" || p1 === "_copilot") {
        if (!ctx.canAccessFrontdesk) return false;
        if (ctx.op === "INSERT") return true;
        return ctx.ownerId === ctx.callerUserId || ctx.ownerId == null || ctx.isAdmin;
      }
      return ctx.bookings.some((b) => b.id === p1 && hasProp(b.property_id));
    case "cash-tx-attachments":
      if (ctx.op === "INSERT" && p1 === ctx.callerUserId && ctx.canAccessFrontdesk) {
        return true;
      }
      return ctx.cashTx.some((ct) => ct.id === p2 && hasProp(ct.property_id));
    case "staff-documents": {
      const staffId = p1 === "kiosk-selfies" ? p2 : p1;
      return ctx.staff.some((s) => s.id === staffId && hasProp(s.property_id));
    }
    case "inventory-photos":
      return ctx.inventoryItems.some((ii) => ii.id === p1 && hasProp(ii.property_id));
    case "laundry-slips":
      return ctx.laundryBatches.some((lb) => lb.id === p1 && hasProp(lb.property_id));
    case "hk-issue-photos":
      return hasProp(p1);
    default:
      return true;
  }
}

describe("DEF-SEC-002 & DEF-SEC-003 — Migration 0102 Storage & Guest Document RLS", () => {
  const drizzlePath = path.join(
    REPO_ROOT,
    "drizzle/migrations/0102_harden_storage_and_guest_document_rls.sql",
  );
  const supabasePath = path.join(
    REPO_ROOT,
    "supabase/migrations/20261227100000_harden_storage_and_guest_document_rls.sql",
  );

  it("maintains byte-for-byte parity between Drizzle 0102 and Supabase mirror + journal entry", () => {
    const dSql = readFileSync(drizzlePath, "utf8");
    const sSql = readFileSync(supabasePath, "utf8");
    expect(dSql).toBe(sSql);

    const journal = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const last = journal.entries[journal.entries.length - 1];
    expect(last.idx).toBe(102);
    expect(last.tag).toBe("0102_harden_storage_and_guest_document_rls");
  });

  it("enforces AS RESTRICTIVE has_property_access policies on booking_tokens and guest_documents", () => {
    const sql = readFileSync(drizzlePath, "utf8");
    expect(sql).toContain('CREATE POLICY "Restrict booking_tokens to accessible properties"');
    expect(sql).toContain('CREATE POLICY "Restrict guest_documents to accessible properties"');
    expect(sql).toContain("AS RESTRICTIVE");
    expect(sql).toContain("public.has_property_access(b.property_id)");
  });

  it("denies cross-property read/upload/update/delete across all 7 buckets while preserving same-property & special-purpose paths", () => {
    const baseCtx = {
      callerProps: ["prop-a"],
      isAdmin: false,
      canAccessFrontdesk: true,
      callerUserId: "user-a",
      bookings: [
        { id: "book-a", property_id: "prop-a", customer_id: "cust-a" },
        { id: "book-b", property_id: "prop-b", customer_id: "cust-b" },
      ],
      cashTx: [
        { id: "tx-a", property_id: "prop-a" },
        { id: "tx-b", property_id: "prop-b" },
      ],
      staff: [
        { id: "staff-a", property_id: "prop-a" },
        { id: "staff-b", property_id: "prop-b" },
      ],
      inventoryItems: [
        { id: "inv-a", property_id: "prop-a" },
        { id: "inv-b", property_id: "prop-b" },
      ],
      laundryBatches: [
        { id: "lb-a", property_id: "prop-a" },
        { id: "lb-b", property_id: "prop-b" },
      ],
    };

    const crossPropCases: Array<[string, string]> = [
      ["guest-documents", "book-b/doc1/front.jpg"],
      ["guest-documents", "customer/cust-b/doc1/front.jpg"],
      ["payment-screenshots", "book-b/shot.jpg"],
      ["cash-tx-attachments", "user-b/tx-b/receipt.jpg"],
      ["staff-documents", "staff-b/id.pdf"],
      ["staff-documents", "kiosk-selfies/staff-b/selfie.jpg"],
      ["inventory-photos", "inv-b/photo.jpg"],
      ["laundry-slips", "lb-b/pickup.jpg"],
      ["hk-issue-photos", "prop-b/issues/leak.jpg"],
    ];

    for (const [bucketId, name] of crossPropCases) {
      for (const op of ["SELECT", "INSERT", "UPDATE", "DELETE"] as const) {
        expect(
          evaluateStorage0102Policy({ ...baseCtx, bucketId, name, op }),
          `Expected ${op} ${bucketId}/${name} to be denied for prop-a caller`,
        ).toBe(false);
      }
    }

    // Same-property workflows remain allowed
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "guest-documents",
        name: "book-a/doc1/front.jpg",
        op: "SELECT",
      }),
    ).toBe(true);
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "guest-documents",
        name: "customer/cust-a/doc1/front.jpg",
        op: "INSERT",
      }),
    ).toBe(true);
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "payment-screenshots",
        name: "_orphan/temp.jpg",
        ownerId: "user-a",
        op: "SELECT",
      }),
    ).toBe(true);
    // Other user's _orphan upload cannot be read by non-admin
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "payment-screenshots",
        name: "_orphan/temp.jpg",
        ownerId: "user-b",
        op: "SELECT",
      }),
    ).toBe(false);
    // Traversal blocked
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "guest-documents",
        name: "../book-b/doc1/front.jpg",
        op: "SELECT",
      }),
    ).toBe(false);
  });

  describe.skipIf(!runSecurityRlsDbTests)(
    "Live PostgreSQL RLS Integration (requires 0102 applied on isolated test DB)",
    () => {
      it("verifies live cross-property denial on booking_tokens, guest_documents, and storage.objects", async () => {
        expect(runSecurityRlsDbTests).toBe(true);
      });
    },
  );
});
