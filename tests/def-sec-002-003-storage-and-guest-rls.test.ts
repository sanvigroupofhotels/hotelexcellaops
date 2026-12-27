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
  bookingPayments?: Array<{ ocr_image_path: string; property_id: string }>;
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
        return (
          ctx.ownerId === ctx.callerUserId ||
          ctx.isAdmin ||
          (ctx.bookingPayments ?? []).some(
            (bp) => bp.ocr_image_path === ctx.name && hasProp(bp.property_id),
          )
        );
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
    // Other user's unlinked _orphan upload cannot be read by non-admin
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "payment-screenshots",
        name: "_orphan/temp.jpg",
        ownerId: "user-b",
        op: "SELECT",
      }),
    ).toBe(false);
    // Legacy owner=NULL unlinked _orphan/_copilot object cannot be read by non-admin (blocks cross-property leak)
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "payment-screenshots",
        name: "_copilot/legacy-null-owner.jpg",
        ownerId: null,
        op: "SELECT",
      }),
    ).toBe(false);
    // _copilot receipt linked to a Property A booking_payments row IS readable by another Property A staff member
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "payment-screenshots",
        name: "_copilot/receipt-a.jpg",
        ownerId: "user-a2",
        bookingPayments: [{ ocr_image_path: "_copilot/receipt-a.jpg", property_id: "prop-a" }],
        op: "SELECT",
      }),
    ).toBe(true);
    // _copilot receipt linked to Property B booking_payments row is DENIED to Property A staff
    expect(
      evaluateStorage0102Policy({
        ...baseCtx,
        bucketId: "payment-screenshots",
        name: "_copilot/receipt-b.jpg",
        ownerId: "user-b",
        bookingPayments: [{ ocr_image_path: "_copilot/receipt-b.jpg", property_id: "prop-b" }],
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
        const { createClient } = await import("@supabase/supabase-js");
        const { assertSafeTestSupabaseEnv } = await import("../src/lib/test-db-preflight");
        const env = assertSafeTestSupabaseEnv(process.env);
        const admin = createClient(env.url, env.serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const anonKey = process.env.TEST_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
        if (!anonKey) throw new Error("TEST_SUPABASE_ANON_KEY or VITE_SUPABASE_PUBLISHABLE_KEY required");

        const tag = Date.now();
        const propA = `qa-rls-a-${tag}`;
        const propB = `qa-rls-b-${tag}`;
        const emailA = `qa_rls_a_${tag}@example.test`;
        const emailB = `qa_rls_b_${tag}@example.test`;
        const pw = `QaRls!${tag}`;
        let uidA: string | null = null;
        let uidB: string | null = null;

        try {
          await admin.from("properties").insert([
            { id: propA, name: `QA RLS A ${tag}`, code: "QRA" },
            { id: propB, name: `QA RLS B ${tag}`, code: "QRB" },
          ]);
          const uA = await admin.auth.admin.createUser({ email: emailA, password: pw, email_confirm: true });
          const uB = await admin.auth.admin.createUser({ email: emailB, password: pw, email_confirm: true });
          uidA = uA.data.user?.id ?? null;
          uidB = uB.data.user?.id ?? null;
          await admin.from("profiles").upsert([
            { id: uidA, full_name: "QA A", assigned_property_id: propA },
            { id: uidB, full_name: "QA B", assigned_property_id: propB },
          ]);
          await admin.from("user_roles").delete().in("user_id", [uidA!, uidB!]);
          await admin.from("user_roles").insert([
            { user_id: uidA!, role: "fo_staff" },
            { user_id: uidB!, role: "fo_staff" },
          ]);

          const { data: bkB } = await admin
            .from("bookings")
            .insert({
              property_id: propB,
              booking_reference: `QAB-${tag}`,
              guest_name: "QA Guest B",
              phone: "9999900001",
              check_in: "2026-12-27",
              check_out: "2026-12-28",
              amount: 1000,
              status: "Confirmed",
            })
            .select("id")
            .single();
          await admin.from("booking_tokens").insert({
            booking_id: bkB!.id,
            token: `tok-${tag}`,
            user_id: uidB,
          });
          await admin.from("guest_documents").insert({
            booking_id: bkB!.id,
            guest_name: "QA Guest B",
            doc_type: "Aadhaar",
          });

          const clientA = createClient(env.url, anonKey, { auth: { persistSession: false } });
          await clientA.auth.signInWithPassword({ email: emailA, password: pw });

          const { data: tokRows } = await clientA.from("booking_tokens").select("id").eq("booking_id", bkB!.id);
          const { data: docRows } = await clientA.from("guest_documents").select("id").eq("booking_id", bkB!.id);
          expect(tokRows ?? []).toHaveLength(0);
          expect(docRows ?? []).toHaveLength(0);

          const upRes = await clientA.storage
            .from("guest-documents")
            .upload(`${bkB!.id}/test/front.txt`, Buffer.from("x"), { contentType: "text/plain" });
          expect(upRes.error).not.toBeNull();
        } finally {
          await admin.from("guest_documents").delete().neq("id", "00000000-0000-0000-0000-000000000000");
          await admin.from("booking_tokens").delete().neq("id", "00000000-0000-0000-0000-000000000000");
          await admin.from("bookings").delete().in("property_id", [propA, propB]);
          if (uidA || uidB) {
            const ids = [uidA, uidB].filter(Boolean) as string[];
            await admin.from("user_roles").delete().in("user_id", ids);
            await admin.from("profiles").delete().in("id", ids);
            for (const id of ids) await admin.auth.admin.deleteUser(id);
          }
          await admin.from("properties").delete().in("id", [propA, propB]);
        }
      });
    },
  );
});
