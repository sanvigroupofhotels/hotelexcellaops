import { describe, it, expect } from "vitest";
import {
  assertDevEnvConfig,
  assertSupabaseOk,
  buildFixtureSpec,
  buildLoginUrl,
  classifyConsoleError,
  classifyHttpResponse,
  classifyRequestFailure,
  hasVisibleTextInRoot,
  POST_LOGIN_READY_SELECTOR,
  runCleanup,
} from "../scripts/dev-browser-uat.mjs";

describe("dev-browser-uat helpers, URL guard & cleanup safety", () => {
  it("assertDevEnvConfig accepts exact DEV host and rejects spoofed/non-DEV URLs", () => {
    expect(() =>
      assertDevEnvConfig({
        SUPABASE_PROJECT_ID: "ggfkhtmwiozknbfugdtj",
        EXPECTED_SUPABASE_PROJECT_REF: "ggfkhtmwiozknbfugdtj",
        SUPABASE_URL: "https://ggfkhtmwiozknbfugdtj.supabase.co",
        VITE_SUPABASE_URL: "https://ggfkhtmwiozknbfugdtj.supabase.co",
      }),
    ).not.toThrow();

    const badUrls = [
      "https://ggfkhtmwiozknbfugdtj.supabase.co.evil.com",
      "https://ggfkhtmwiozknbfugdtj.supabase.co:8443",
      "https://user:pass@ggfkhtmwiozknbfugdtj.supabase.co",
      "http://ggfkhtmwiozknbfugdtj.supabase.co",
      "https://zkvstlhjrzvdsllasvsx.supabase.co",
    ];
    for (const bad of badUrls) {
      expect(() =>
        assertDevEnvConfig({
          SUPABASE_PROJECT_ID: "ggfkhtmwiozknbfugdtj",
          EXPECTED_SUPABASE_PROJECT_REF: "ggfkhtmwiozknbfugdtj",
          SUPABASE_URL: bad,
        }),
      ).toThrow();
    }
  });

  it("buildFixtureSpec uses QA_<MODULE>_<TESTCASE>_<RUNID> and relative dates", () => {
    const fixedDate = new Date("2026-12-25T10:00:00Z");
    const spec = buildFixtureSpec("998877", fixedDate);

    expect(spec.checkIn).toBe("2026-12-25");
    expect(spec.checkOut).toBe("2026-12-27");
    expect(spec.booking1Guest).toBe("QA_MOD01_TC009_998877");
    expect(spec.booking2Guest).toBe("QA_MOD02_TC006_998877");
    expect(spec.booking2DueFormatted).toBe("2,000");
  });

  it("assertSupabaseOk throws immediately when Supabase returns an error", () => {
    expect(() =>
      assertSupabaseOk({ data: null, error: { message: "insert rejected" } }, "bookings.insert"),
    ).toThrow("bookings.insert: insert rejected");
  });

  it("runCleanup deletes activity_log by tracked property IDs, verifies user_roles & auth user removal, and checks baseline IDs", async () => {
    const calls = [];
    const baselineIds = ["bpa-1", "bpa-2"];
    const sb = {
      from: (table) => ({
        delete: () => ({
          in: async (col, vals) => {
            calls.push({ op: "delete", table, col, vals });
            return { error: null };
          },
        }),
        select: () => ({
          in: async (_col, vals) => {
            if (table === "booking_payment_activities" && vals.includes("bpa-1")) {
              return { count: 2, error: null };
            }
            return { count: 0, error: null };
          },
        }),
      }),
      auth: {
        admin: {
          deleteUser: async (uid) => {
            calls.push({ op: "deleteUser", uid });
            return { error: null };
          },
          getUserById: async (uid) => {
            calls.push({ op: "getUserById", uid });
            return { data: { user: null }, error: null };
          },
        },
      },
    };

    await runCleanup(
      sb,
      {
        authUsers: ["u1"],
        userRoles: ["ur1"],
        bookings: ["b1"],
        bookingItems: ["bi1"],
        bookingRoomAssignments: ["bra1"],
        customers: ["c1"],
        rooms: ["r1"],
        properties: ["qa-mod01-tc009-123-1"],
      },
      baselineIds,
    );

    expect(calls.find((c) => c.table === "activity_log")).toEqual({
      op: "delete",
      table: "activity_log",
      col: "property_key",
      vals: ["qa-mod01-tc009-123-1"],
    });
    expect(calls.find((c) => c.op === "getUserById")).toEqual({ op: "getUserById", uid: "u1" });
  });

  it("runCleanup throws if auth user still exists, getUserById errors, user_roles remain, or baseline IDs are missing", async () => {
    const makeSb = ({ authStillExists = false, authLookupError = null, userRolesRemain = 0, baselinePresent = 2 } = {}) => ({
      from: (table) => ({
        delete: () => ({
          in: async () => ({ error: null }),
        }),
        select: () => ({
          in: async (_col, vals) => {
            if (table === "user_roles") return { count: userRolesRemain, error: null };
            if (table === "booking_payment_activities" && vals.includes("bpa-1")) {
              return { count: baselinePresent, error: null };
            }
            return { count: 0, error: null };
          },
        }),
      }),
      auth: {
        admin: {
          deleteUser: async () => ({ error: null }),
          getUserById: async (uid) => ({
            data: { user: authStillExists ? { id: uid } : null },
            error: authLookupError,
          }),
        },
      },
    });

    const registry = {
      authUsers: ["u1"],
      userRoles: ["ur1"],
      bookings: ["b1"],
      bookingItems: [],
      bookingRoomAssignments: [],
      customers: [],
      rooms: [],
      properties: ["p1"],
    };

    await expect(runCleanup(makeSb({ authStillExists: true }), registry, ["bpa-1", "bpa-2"])).rejects.toThrow(
      "auth.users cleanup incomplete: user u1 still exists",
    );
    await expect(
      runCleanup(makeSb({ authLookupError: { status: 500, message: "auth service unavailable" } }), registry, ["bpa-1", "bpa-2"]),
    ).rejects.toThrow("auth.users verify failed (u1): auth service unavailable");
    await expect(
      runCleanup(makeSb({ authLookupError: { status: 404, message: "User not found" } }), registry, ["bpa-1", "bpa-2"]),
    ).resolves.toBeUndefined();
    await expect(runCleanup(makeSb({ userRolesRemain: 1 }), registry, ["bpa-1", "bpa-2"])).rejects.toThrow(
      "user_roles cleanup incomplete: 1 tracked rows remain",
    );
    await expect(runCleanup(makeSb({ baselinePresent: 1 }), registry, ["bpa-1", "bpa-2"])).rejects.toThrow(
      "booking_payment_activities baseline mismatch: expected=2, present=1",
    );
  });

  it("classifies expected hydration aborts & Lovable dev asset 404s separately from real failures", () => {
    expect(
      classifyRequestFailure(
        "GET",
        "https://ggfkhtmwiozknbfugdtj.supabase.co/rest/v1/rooms?property_id=eq.hotel-excella",
        "net::ERR_ABORTED",
      ).kind,
    ).toBe("known_hydration_abort");

    expect(
      classifyRequestFailure(
        "POST",
        "https://ggfkhtmwiozknbfugdtj.supabase.co/rest/v1/rpc/my_permissions",
        "net::ERR_ABORTED",
      ).kind,
    ).toBe("known_hydration_abort");

    expect(
      classifyRequestFailure(
        "GET",
        "https://ggfkhtmwiozknbfugdtj.supabase.co/rest/v1/bookings?property_id=eq.qa-mod01-tc009-123-1",
        "net::ERR_ABORTED",
      ).kind,
    ).toBe("failure");

    expect(
      classifyRequestFailure(
        "GET",
        "https://ggfkhtmwiozknbfugdtj.supabase.co/rest/v1/rooms?property_id=eq.hotel-excella",
        "net::ERR_FAILED",
      ).kind,
    ).toBe("failure");

    expect(
      classifyHttpResponse(
        404,
        "http://127.0.0.1:4173/__l5e/assets-v1/796ad29e-fd77-40ca-82ce-7aa6f454bc4f/excella-crown-white-complete.webp",
      ).kind,
    ).toBe("known_dev_asset_404");

    expect(
      classifyHttpResponse(500, "https://ggfkhtmwiozknbfugdtj.supabase.co/rest/v1/bookings").kind,
    ).toBe("failure");

    expect(
      classifyConsoleError("Failed to load resource: the server responded with a status of 404 ()", true).kind,
    ).toBe("known_dev_asset_404_console");

    expect(
      classifyConsoleError("Failed to load resource: the server responded with a status of 404 ()", false).kind,
    ).toBe("failure");
  });

  it("hasVisibleTextInRoot fails when target text is only in a CSS-hidden child and passes when leaf is visible", () => {
    const makeDom = (leafVisible) => {
      const mainEl = {
        style: { display: "block", visibility: "visible", opacity: "1" },
        parentElement: null,
        getBoundingClientRect: () => ({ width: 1200, height: 800 }),
        getClientRects: () => [{ width: 1200, height: 800 }],
      };
      const hiddenOrVisibleLeaf = {
        style: leafVisible
          ? { display: "block", visibility: "visible", opacity: "1" }
          : { display: "none", visibility: "visible", opacity: "1" },
        parentElement: mainEl,
        getBoundingClientRect: () => (leafVisible ? { width: 140, height: 20 } : { width: 0, height: 0 }),
        getClientRects: () => (leafVisible ? [{ width: 140, height: 20 }] : []),
      };
      const textNode = {
        nodeValue: "QA_MOD01_TC009_123456",
        parentElement: hiddenOrVisibleLeaf,
      };
      const doc = {
        createTreeWalker: () => {
          let yielded = false;
          return {
            nextNode: () => {
              if (yielded) return null;
              yielded = true;
              return textNode;
            },
          };
        },
      };
      const win = {
        getComputedStyle: (el) => el.style,
      };
      return { mainEl, doc, win };
    };

    const hiddenCase = makeDom(false);
    expect(hasVisibleTextInRoot(hiddenCase.mainEl, "QA_MOD01_TC009_123456", hiddenCase.doc, hiddenCase.win)).toBe(false);

    const visibleCase = makeDom(true);
    expect(hasVisibleTextInRoot(visibleCase.mainEl, "QA_MOD01_TC009_123456", visibleCase.doc, visibleCase.win)).toBe(true);
  });

  it("post-login readiness selector targets main only so mobile-hidden aside cannot satisfy it", () => {
    expect(POST_LOGIN_READY_SELECTOR).toBe("main");
    expect(POST_LOGIN_READY_SELECTOR).not.toContain("aside");
  });

  it("buildLoginUrl encodes next route so /dues lands directly after sign-in", () => {
    expect(buildLoginUrl("http://127.0.0.1:4173", "/dues")).toBe(
      "http://127.0.0.1:4173/login?next=%2Fdues",
    );
    expect(buildLoginUrl("http://127.0.0.1:4173/", "/house-view")).toBe(
      "http://127.0.0.1:4173/login?next=%2Fhouse-view",
    );
  });

  it("includes MOD-09 /operations/voice-ai and /operations/copilot-log routes with visible-main assertions", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const runnerSrc = readFileSync(resolve(process.cwd(), "scripts/dev-browser-uat.mjs"), "utf8");
    expect(runnerSrc).toContain('route: "/operations/voice-ai"');
    expect(runnerSrc).toContain('waitForVisibleMainText(page, "Simulation mode")');
    expect(runnerSrc).toContain('route: "/operations/copilot-log"');
    expect(runnerSrc).toContain('waitForVisibleMainText(page, "Copilot Staff Interactions")');
  });
});
