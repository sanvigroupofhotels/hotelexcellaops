/**
 * Ephemeral DEV Browser UAT runner (TC-MOD01-009 & TC-MOD02-006)
 * Executes strictly against isolated DEV (ggfkhtmwiozknbfugdtj) via .env.development.local.
 * Cleans up only this run's tracked QA_<MODULE>_<TESTCASE>_<RUNID> fixtures and fails on any cleanup/preservation mismatch.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export const DEV_REF = "ggfkhtmwiozknbfugdtj";
export const PROD_REF = "zkvstlhjrzvdsllasvsx";
export const EXPECTED_DEV_HOST = `${DEV_REF}.supabase.co`;
export const POST_LOGIN_READY_SELECTOR = "main";

export function buildLoginUrl(baseUrl, nextRoute) {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  if (!nextRoute) return `${cleanBase}/login`;
  return `${cleanBase}/login?next=${encodeURIComponent(nextRoute)}`;
}

const HYDRATION_QUERY_PREFIXES = [
  "/rest/v1/user_roles",
  "/rest/v1/rpc/my_permissions",
  "/rest/v1/app_settings",
  "/rest/v1/properties",
  "/rest/v1/profiles",
];

export function classifyRequestFailure(method, url, errorText) {
  const err = errorText || "unknown";
  if (err === "net::ERR_ABORTED") {
    try {
      const u = new URL(url);
      if (u.hostname === EXPECTED_DEV_HOST && u.pathname.startsWith("/rest/v1/")) {
        const isDefaultPropQuery = url.includes("hotel-excella");
        const isInitialHydrationQuery = HYDRATION_QUERY_PREFIXES.some((p) => u.pathname.startsWith(p));
        if (isDefaultPropQuery || isInitialHydrationQuery) {
          return { kind: "known_hydration_abort", detail: `ABORTED ${method} ${url}` };
        }
      }
    } catch {
      /* fall through to strict failure */
    }
  }
  return { kind: "failure", detail: `REQUEST_FAILED ${method} ${url}: ${err}` };
}

export function classifyHttpResponse(status, url) {
  if (status < 400 || url.includes("favicon.ico")) {
    return { kind: "ok", detail: null };
  }
  if (status === 404 && url.includes("/__l5e/assets-v1/")) {
    return { kind: "known_dev_asset_404", detail: `HTTP_404 ${url}` };
  }
  return { kind: "failure", detail: `HTTP_${status} ${url}` };
}

export function isElementActuallyVisible(el, win = globalThis.window) {
  if (!el) return false;
  let cur = el;
  while (cur) {
    const style = win?.getComputedStyle ? win.getComputedStyle(cur) : null;
    if (style) {
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
        return false;
      }
    }
    cur = cur.parentElement || null;
  }
  const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
  const rects = typeof el.getClientRects === "function" ? el.getClientRects() : null;
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  if (rects && rects.length === 0) return false;
  return true;
}

export function hasVisibleTextInRoot(rootEl, target, doc = globalThis.document, win = globalThis.window) {
  if (!rootEl || !doc?.createTreeWalker) return false;
  const showText = typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
  const walker = doc.createTreeWalker(rootEl, showText);
  let node = walker.nextNode();
  while (node) {
    if ((node.nodeValue || "").includes(target)) {
      if (isElementActuallyVisible(node.parentElement, win)) {
        return true;
      }
    }
    node = walker.nextNode();
  }
  return false;
}

export function classifyConsoleError(text, hasKnownDevAsset404) {
  if (
    hasKnownDevAsset404 &&
    text === "Failed to load resource: the server responded with a status of 404 ()"
  ) {
    return { kind: "known_dev_asset_404_console", detail: text };
  }
  return { kind: "failure", detail: text };
}

export function parseEnv(filePath) {
  const out = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx > 0) out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

export function assertExactDevUrl(rawUrl, label) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    throw new Error(`ABORT: ${label} is not a valid URL.`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== EXPECTED_DEV_HOST ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      `ABORT: ${label} must be exact https://${EXPECTED_DEV_HOST} (got ${parsed.origin}).`
    );
  }
}

export function assertDevEnvConfig(env) {
  if (
    env.SUPABASE_PROJECT_ID !== DEV_REF ||
    env.EXPECTED_SUPABASE_PROJECT_REF !== DEV_REF
  ) {
    throw new Error("ABORT: Non-DEV SUPABASE_PROJECT_ID or EXPECTED_SUPABASE_PROJECT_REF.");
  }
  assertExactDevUrl(env.SUPABASE_URL, "SUPABASE_URL");
  if (env.VITE_SUPABASE_URL) {
    assertExactDevUrl(env.VITE_SUPABASE_URL, "VITE_SUPABASE_URL");
  }
}

export function assertSupabaseOk(res, label) {
  if (!res) throw new Error(`${label}: empty Supabase response`);
  if (res.error) throw new Error(`${label}: ${res.error.message || JSON.stringify(res.error)}`);
  return res.data;
}

export function formatIsoDate(date) {
  return date.toISOString().slice(0, 10);
}

export function buildFixtureSpec(runId, baseDate = new Date()) {
  const checkInDate = new Date(baseDate.getTime());
  const checkOutDate = new Date(baseDate.getTime() + 2 * 24 * 60 * 60 * 1000);
  const checkIn = formatIsoDate(checkInDate);
  const checkOut = formatIsoDate(checkOutDate);
  const suffix = runId.toLowerCase();

  return {
    runId,
    checkIn,
    checkOut,
    qaEmail: `qa_mod01_tc009_${suffix}@example.invalid`,
    prop1Id: `qa-mod01-tc009-${suffix}-1`,
    prop2Id: `qa-mod01-tc009-${suffix}-2`,
    prop1Name: `QA_MOD01_TC009_${runId}_EXCELLA`,
    prop2Name: `QA_MOD01_TC009_${runId}_SUNRISE`,
    room1Number: `QA_MOD01_TC009_${runId}_101`,
    room2Number: `QA_MOD01_TC009_${runId}_201`,
    customerName: `QA_MOD01_TC009_${runId}_GUEST`,
    booking1Guest: `QA_MOD01_TC009_${runId}`,
    booking2Guest: `QA_MOD02_TC006_${runId}`,
    booking2DueFormatted: "2,000",
    linenName: `QA_MOD03_TC004_${runId}_LINEN`,
    laundryVendorName: `QA_MOD03_TC004_${runId}_VENDOR`,
  };
}

export async function runCleanup(sb, registry, bpaBaselineIds = null) {
  const errors = [];

  const delByIds = async (table, ids) => {
    if (!ids?.length) return;
    const res = await sb.from(table).delete().in("id", ids);
    if (res.error) errors.push(`${table} delete failed: ${res.error.message}`);
  };

  await delByIds("laundry_batch_lines", registry.laundryBatchLines);
  await delByIds("laundry_batches", registry.laundryBatches);
  await delByIds("vendors", registry.vendors);
  await delByIds("linen_types", registry.linenTypes);
  await delByIds("housekeeping_tasks", registry.hkTasks);
  await delByIds("booking_payments", registry.bookingPayments);
  if (registry.bookings.length > 0) {
    const bpaDelRes = await sb.from("booking_payment_activities").delete().in("booking_id", registry.bookings);
    if (bpaDelRes.error) errors.push(`booking_payment_activities delete failed: ${bpaDelRes.error.message}`);
  }
  await delByIds("booking_room_assignments", registry.bookingRoomAssignments);
  await delByIds("booking_items", registry.bookingItems);
  await delByIds("bookings", registry.bookings);
  await delByIds("customers", registry.customers);
  await delByIds("rooms", registry.rooms);

  if (registry.properties.length > 0) {
    const actRes = await sb.from("activity_log").delete().in("property_key", registry.properties);
    if (actRes.error) errors.push(`activity_log delete failed: ${actRes.error.message}`);
  }

  await delByIds("properties", registry.properties);
  await delByIds("user_roles", registry.userRoles);

  for (const uid of registry.authUsers) {
    const authRes = await sb.auth.admin.deleteUser(uid);
    if (authRes.error) errors.push(`auth.users delete failed (${uid}): ${authRes.error.message}`);
  }

  const verifyZeroByIds = async (table, col, ids) => {
    if (!ids?.length) return;
    const res = await sb.from(table).select(col, { count: "exact", head: true }).in(col, ids);
    if (res.error) {
      errors.push(`${table} verify failed: ${res.error.message}`);
    } else if ((res.count ?? 0) !== 0) {
      errors.push(`${table} cleanup incomplete: ${res.count} tracked rows remain`);
    }
  };

  await verifyZeroByIds("laundry_batch_lines", "id", registry.laundryBatchLines);
  await verifyZeroByIds("laundry_batches", "id", registry.laundryBatches);
  await verifyZeroByIds("vendors", "id", registry.vendors);
  await verifyZeroByIds("linen_types", "id", registry.linenTypes);
  await verifyZeroByIds("housekeeping_tasks", "id", registry.hkTasks);
  await verifyZeroByIds("booking_payments", "id", registry.bookingPayments);
  await verifyZeroByIds("booking_room_assignments", "id", registry.bookingRoomAssignments);
  await verifyZeroByIds("booking_items", "id", registry.bookingItems);
  await verifyZeroByIds("bookings", "id", registry.bookings);
  await verifyZeroByIds("customers", "id", registry.customers);
  await verifyZeroByIds("rooms", "id", registry.rooms);
  await verifyZeroByIds("properties", "id", registry.properties);
  await verifyZeroByIds("user_roles", "id", registry.userRoles);

  if (registry.properties.length > 0) {
    const actCheck = await sb
      .from("activity_log")
      .select("id", { count: "exact", head: true })
      .in("property_key", registry.properties);
    if (actCheck.error) {
      errors.push(`activity_log verify failed: ${actCheck.error.message}`);
    } else if ((actCheck.count ?? 0) !== 0) {
      errors.push(`activity_log cleanup incomplete: ${actCheck.count} tracked rows remain`);
    }
  }

  for (const uid of registry.authUsers) {
    const userCheck = await sb.auth.admin.getUserById(uid);
    if (userCheck?.data?.user) {
      errors.push(`auth.users cleanup incomplete: user ${uid} still exists`);
    } else if (userCheck?.error) {
      const msg = userCheck.error.message || JSON.stringify(userCheck.error);
      const status = userCheck.error.status;
      // Supabase returns 404 / "User not found" once deleted; fail closed on any other lookup error.
      if (status !== 404 && !/user not found/i.test(msg)) {
        errors.push(`auth.users verify failed (${uid}): ${msg}`);
      }
    }
  }

  if (registry.bookings.length > 0) {
    const qaBpa = await sb
      .from("booking_payment_activities")
      .select("id", { count: "exact", head: true })
      .in("booking_id", registry.bookings);
    if (qaBpa.error) {
      errors.push(`booking_payment_activities QA check failed: ${qaBpa.error.message}`);
    } else if ((qaBpa.count ?? 0) !== 0) {
      errors.push(`booking_payment_activities leaked ${qaBpa.count} QA rows`);
    }
  }

  if (Array.isArray(bpaBaselineIds) && bpaBaselineIds.length > 0) {
    const bpaPreserved = await sb
      .from("booking_payment_activities")
      .select("id", { count: "exact", head: true })
      .in("id", bpaBaselineIds);
    if (bpaPreserved.error) {
      errors.push(`booking_payment_activities baseline verify failed: ${bpaPreserved.error.message}`);
    } else if ((bpaPreserved.count ?? 0) !== bpaBaselineIds.length) {
      errors.push(
        `booking_payment_activities baseline mismatch: expected=${bpaBaselineIds.length}, present=${bpaPreserved.count}`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(`FATAL CLEANUP FAILURE:\n- ${errors.join("\n- ")}`);
  }
}

export async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const { chromium } = await import("playwright");

  const env = parseEnv(path.resolve(".env.development.local"));
  assertDevEnvConfig(env);

  const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:4173";
  const ARTIFACT_DIR = process.env.UAT_ARTIFACT_DIR || "/tmp/heos-dev-browser-uat";
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = `${Date.now().toString().slice(-6)}`;
  const spec = buildFixtureSpec(runId);

  const registry = {
    authUsers: [],
    userRoles: [],
    laundryBatchLines: [],
    laundryBatches: [],
    vendors: [],
    linenTypes: [],
    hkTasks: [],
    bookings: [],
    bookingPayments: [],
    bookingItems: [],
    bookingRoomAssignments: [],
    customers: [],
    rooms: [],
    properties: [],
  };

  const bpaBeforeRows = assertSupabaseOk(
    await sb.from("booking_payment_activities").select("id"),
    "booking_payment_activities.baseline"
  );
  const bpaBaselineIds = (bpaBeforeRows ?? []).map((r) => r.id);

  const results = [];
  const viewports = [
    { name: "desktop", width: 1440, height: 900 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "mobile", width: 390, height: 844 },
  ];

  let mainError = null;
  try {
    const qaPassword = `Qa!${crypto.randomUUID()}`;
    const uData = assertSupabaseOk(
      await sb.auth.admin.createUser({
        email: spec.qaEmail,
        password: qaPassword,
        email_confirm: true,
      }),
      "auth.admin.createUser"
    );
    const uid = uData.user.id;
    registry.authUsers.push(uid);

    const roleRow = assertSupabaseOk(
      await sb.from("user_roles").insert({ user_id: uid, role: "admin" }).select("id").single(),
      "user_roles.insert"
    );
    registry.userRoles.push(roleRow.id);

    assertSupabaseOk(
      await sb.from("properties").insert([
        { id: spec.prop1Id, code: `Q1${runId.slice(-3)}`, name: spec.prop1Name, active: true },
        { id: spec.prop2Id, code: `Q2${runId.slice(-3)}`, name: spec.prop2Name, active: true },
      ]),
      "properties.insert"
    );
    registry.properties.push(spec.prop1Id, spec.prop2Id);

    const roomRows = assertSupabaseOk(
      await sb
        .from("rooms")
        .insert([
          { property_id: spec.prop1Id, room_number: spec.room1Number, floor: 1, room_type: "Oak", user_id: uid },
          { property_id: spec.prop2Id, room_number: spec.room2Number, floor: 2, room_type: "Deluxe Single", user_id: uid },
        ])
        .select("id"),
      "rooms.insert"
    );
    for (const r of roomRows) registry.rooms.push(r.id);
    const [r1] = roomRows;

    const cust = assertSupabaseOk(
      await sb
        .from("customers")
        .insert({ guest_name: spec.customerName, phone: "9000000002", user_id: uid })
        .select("id")
        .single(),
      "customers.insert"
    );
    registry.customers.push(cust.id);

    const bkRows = assertSupabaseOk(
      await sb
        .from("bookings")
        .insert([
          {
            property_id: spec.prop1Id,
            customer_id: cust.id,
            guest_name: spec.booking1Guest,
            check_in: spec.checkIn,
            check_out: spec.checkOut,
            status: "Confirmed",
            amount: 4000,
            advance_paid: 0,
            user_id: uid,
          },
          {
            property_id: spec.prop2Id,
            customer_id: cust.id,
            guest_name: spec.booking2Guest,
            check_in: spec.checkIn,
            check_out: spec.checkOut,
            status: "Checked-In",
            amount: 2500,
            advance_paid: 0,
            user_id: uid,
          },
        ])
        .select("id,guest_name"),
      "bookings.insert"
    );
    for (const b of bkRows) registry.bookings.push(b.id);
    const bk1 = bkRows.find((b) => b.guest_name === spec.booking1Guest);
    const bk2 = bkRows.find((b) => b.guest_name === spec.booking2Guest);

    const payRows = assertSupabaseOk(
      await sb
        .from("booking_payments")
        .insert([
          { booking_id: bk1.id, amount: 1000, payment_mode: "Cash", collected_by: "QA", user_id: uid },
          { booking_id: bk2.id, amount: 500, payment_mode: "Cash", collected_by: "QA", user_id: uid },
        ])
        .select("id"),
      "booking_payments.insert"
    );
    for (const p of payRows) registry.bookingPayments.push(p.id);

    const itemRow = assertSupabaseOk(
      await sb
        .from("booking_items")
        .insert({
          booking_id: bk1.id,
          check_in: spec.checkIn,
          check_out: spec.checkOut,
          item_status: "Confirmed",
          assigned_room_id: r1.id,
          rate: 2000,
        })
        .select("id")
        .single(),
      "booking_items.insert"
    );
    registry.bookingItems.push(itemRow.id);

    const segRow = assertSupabaseOk(
      await sb
        .from("booking_room_assignments")
        .insert({
          booking_id: bk1.id,
          item_id: itemRow.id,
          room_id: r1.id,
          start_date: spec.checkIn,
          end_date: spec.checkOut,
          user_id: uid,
        })
        .select("id")
        .single(),
      "booking_room_assignments.insert"
    );
    registry.bookingRoomAssignments.push(segRow.id);

    // MOD-03 synthetic fixtures (Housekeeping task & Laundry batch)
    const hkTaskRow = assertSupabaseOk(
      await sb
        .from("housekeeping_tasks")
        .insert({
          room_id: r1.id,
          business_date: spec.checkIn,
          type: "checkout_clean",
          booking_id: bk1.id,
        })
        .select("id")
        .single(),
      "housekeeping_tasks.insert"
    );
    registry.hkTasks.push(hkTaskRow.id);

    const linenRow = assertSupabaseOk(
      await sb
        .from("linen_types")
        .insert({ name: spec.linenName, active: true })
        .select("id,name")
        .single(),
      "linen_types.insert"
    );
    registry.linenTypes.push(linenRow.id);

    const vendorRow = assertSupabaseOk(
      await sb
        .from("vendors")
        .insert({ name: spec.laundryVendorName, contact_person: "QA Vendor", phone: "9000000009" })
        .select("id,name")
        .single(),
      "vendors.insert"
    );
    registry.vendors.push(vendorRow.id);

    const batchRow = assertSupabaseOk(
      await sb
        .from("laundry_batches")
        .insert({
          business_date: spec.checkIn,
          vendor_id: vendorRow.id,
          vendor_name_at_time: vendorRow.name,
          property_id: spec.prop1Id,
        })
        .select("id")
        .single(),
      "laundry_batches.insert"
    );
    registry.laundryBatches.push(batchRow.id);

    const batchLineRow = assertSupabaseOk(
      await sb
        .from("laundry_batch_lines")
        .insert({
          batch_id: batchRow.id,
          linen_type_id: linenRow.id,
          linen_name_at_time: linenRow.name,
          qty_heos_queue: 4,
          qty_sent: 4,
          qty_returned_ok: 0,
        })
        .select("id")
        .single(),
      "laundry_batch_lines.insert"
    );
    registry.laundryBatchLines.push(batchLineRow.id);

    const waitForVisibleMainText = async (page, text) => {
      await page.waitForFunction(
        (target) => {
          const main = document.querySelector("main");
          if (!main) return false;
          const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node) {
            if ((node.nodeValue || "").includes(target)) {
              let cur = node.parentElement;
              let visible = Boolean(cur);
              const leaf = cur;
              while (cur && visible) {
                const st = window.getComputedStyle(cur);
                if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) {
                  visible = false;
                  break;
                }
                cur = cur.parentElement;
              }
              if (visible && leaf) {
                const rect = leaf.getBoundingClientRect();
                const rects = leaf.getClientRects();
                if (rect.width > 0 && rect.height > 0 && rects.length > 0) {
                  return true;
                }
              }
            }
            node = walker.nextNode();
          }
          return false;
        },
        text,
        { timeout: 10000 }
      );
    };

    const browser = await chromium.launch({ headless: true });
    try {
      const propertyGroups = [
        {
          propertyId: spec.prop1Id,
          propertyName: spec.prop1Name,
          routes: [
            {
              route: "/house-view",
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, spec.room1Number);
              },
            },
            {
              route: `/bookings/${bk1.id}`,
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, spec.booking1Guest);
                await waitForVisibleMainText(page, spec.room1Number);
              },
            },
            {
              route: "/housekeeping",
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, spec.room1Number);
              },
            },
            {
              route: "/laundry",
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, "Laundry");
              },
            },
            {
              route: "/operations/voice-ai",
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, "Simulation mode");
              },
            },
            {
              route: "/operations/copilot-log",
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, "Copilot Staff Interactions");
              },
            },
          ],
        },
        {
          propertyId: spec.prop2Id,
          propertyName: spec.prop2Name,
          routes: [
            {
              route: "/dues",
              assertRendered: async (page) => {
                await waitForVisibleMainText(page, spec.booking2Guest);
                const bodyText = await page.locator("main").innerText();
                if (!/2,?000/.test(bodyText)) {
                  throw new Error(`/dues missing expected outstanding balance ${spec.booking2DueFormatted}`);
                }
              },
            },
          ],
        },
      ];

      for (const vp of viewports) {
        for (const group of propertyGroups) {
          // Fresh browser context per property so PropertyProvider hydrates activePropertyId on mount.
          const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
          await context.addInitScript((propId) => {
            window.localStorage.setItem("heos_active_property_id", propId);
          }, group.propertyId);
          const page = await context.newPage();
          const consoleErrors = [];
          const httpFailures = [];
          const hydrationAborts = [];
          const devAsset404s = [];

          page.on("pageerror", (e) => consoleErrors.push(e.message));
          page.on("console", (m) => {
            if (m.type() === "error") {
              const c = classifyConsoleError(m.text(), devAsset404s.length > 0);
              if (c.kind === "failure") {
                consoleErrors.push(c.detail);
              }
            }
          });
          page.on("requestfailed", (req) => {
            const c = classifyRequestFailure(req.method(), req.url(), req.failure()?.errorText);
            if (c.kind === "known_hydration_abort") {
              hydrationAborts.push(c.detail);
            } else {
              httpFailures.push(c.detail);
            }
          });
          page.on("response", (res) => {
            const c = classifyHttpResponse(res.status(), res.url());
            if (c.kind === "known_dev_asset_404") {
              devAsset404s.push(c.detail);
            } else if (c.kind === "failure") {
              httpFailures.push(c.detail);
            }
          });

          try {
            const firstRoute = group.routes[0]?.route;
            const loginUrl = buildLoginUrl(BASE_URL, firstRoute);
            const loginNav = await page.goto(loginUrl, { waitUntil: "networkidle" });
            if (!loginNav || !loginNav.ok()) {
              throw new Error(`Failed to load /login (${vp.name}): status=${loginNav?.status()}`);
            }
            const logActivitySettled = page
              .waitForResponse((res) => res.url().includes("/rest/v1/rpc/log_activity"), { timeout: 10000 })
              .catch(() => null);
            await page.fill('input[autocomplete="username"], input[type="email"], input[name="email"]', spec.qaEmail);
            await page.fill('input[type="password"]', qaPassword);
            await page.click('button[type="submit"]');
            await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 15000 });
            await logActivitySettled;
            await page.waitForLoadState("networkidle");
            await page.locator(POST_LOGIN_READY_SELECTOR).first().waitFor({ timeout: 10000 });

            const activePid = await page.evaluate(() => window.localStorage.getItem("heos_active_property_id"));
            if (activePid !== group.propertyId) {
              throw new Error(`Expected active property ${group.propertyId}, got ${activePid}`);
            }

            for (const rc of group.routes) {
              consoleErrors.length = 0;
              httpFailures.length = 0;
              hydrationAborts.length = 0;
              devAsset404s.length = 0;
              const slug = rc.route.replaceAll("/", "_").replace(/^_/, "");
              const shot = path.join(ARTIFACT_DIR, `${vp.name}_${slug}.png`);
              try {
                const currentPath = new URL(page.url()).pathname;
                if (currentPath !== rc.route) {
                  const navRes = await page.goto(`${BASE_URL}${rc.route}`, { waitUntil: "networkidle" });
                  if (!navRes || !navRes.ok()) {
                    throw new Error(`Navigation failed for ${rc.route} (${vp.name}): status=${navRes?.status()}`);
                  }
                } else {
                  await page.waitForLoadState("networkidle");
                }
                const actualPath = new URL(page.url()).pathname;
                if (actualPath !== rc.route) {
                  throw new Error(`Unexpected redirect for ${rc.route} (${vp.name}): landed on ${actualPath}`);
                }
                await rc.assertRendered(page);
                await page.waitForTimeout(300);
                await page.waitForLoadState("networkidle");
                const overflow = await page.evaluate(
                  () => document.documentElement.scrollWidth > window.innerWidth + 2
                );
                await page.screenshot({ path: shot, fullPage: true });
                results.push({
                  viewport: vp.name,
                  propertyId: group.propertyId,
                  route: rc.route,
                  status: overflow || consoleErrors.length > 0 || httpFailures.length > 0 ? "FAIL" : "PASS",
                  overflow,
                  consoleErrorCount: consoleErrors.length,
                  httpFailureCount: httpFailures.length,
                  consoleErrors: [...new Set(consoleErrors)].slice(0, 15),
                  httpFailures: [...new Set(httpFailures)].slice(0, 25),
                  environmentWarnings: {
                    hydrationAbortsCount: hydrationAborts.length,
                    hydrationAbortsSample: [...new Set(hydrationAborts)].slice(0, 10),
                    devAsset404Count: devAsset404s.length,
                    devAsset404Urls: [...new Set(devAsset404s)],
                  },
                  screenshot: path.basename(shot),
                });
              } catch (routeErr) {
                await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
                results.push({
                  viewport: vp.name,
                  propertyId: group.propertyId,
                  route: rc.route,
                  status: "FAIL",
                  error: routeErr?.message || String(routeErr),
                  consoleErrorCount: consoleErrors.length,
                  httpFailureCount: httpFailures.length,
                  consoleErrors: [...new Set(consoleErrors)].slice(0, 15),
                  httpFailures: [...new Set(httpFailures)].slice(0, 25),
                  environmentWarnings: {
                    hydrationAbortsCount: hydrationAborts.length,
                    hydrationAbortsSample: [...new Set(hydrationAborts)].slice(0, 10),
                    devAsset404Count: devAsset404s.length,
                    devAsset404Urls: [...new Set(devAsset404s)],
                  },
                  screenshot: path.basename(shot),
                });
              }
            }
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }

    const failed = results.filter((r) => r.status !== "PASS");
    if (failed.length > 0) {
      throw new Error(`Browser UAT failed checks: ${JSON.stringify(failed)}`);
    }
  } catch (err) {
    mainError = err;
  } finally {
    fs.writeFileSync(path.join(ARTIFACT_DIR, "uat_results.json"), JSON.stringify(results, null, 2));
    console.log("Browser UAT results:", JSON.stringify(results, null, 2));
    try {
      await runCleanup(sb, registry, bpaBaselineIds);
    } catch (cleanupErr) {
      if (mainError) {
        throw new Error(`${mainError.message}\n\n${cleanupErr.message}`);
      }
      throw cleanupErr;
    }
  }

  if (mainError) throw mainError;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
