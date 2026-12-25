/**
 * Ephemeral DEV Browser UAT runner (TC-MOD01-009 & TC-MOD02-006)
 * Executes strictly against isolated DEV (ggfkhtmwiozknbfugdtj) via .env.development.local.
 * Cleans up only this run's tracked QA_<MODULE>_<TESTCASE>_<RUNID> fixtures and fails on any cleanup/count mismatch.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export const DEV_REF = "ggfkhtmwiozknbfugdtj";
export const PROD_REF = "zkvstlhjrzvdsllasvsx";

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

export function assertDevEnvConfig(env) {
  if (
    env.SUPABASE_PROJECT_ID !== DEV_REF ||
    env.EXPECTED_SUPABASE_PROJECT_REF !== DEV_REF ||
    !String(env.SUPABASE_URL || "").includes(DEV_REF) ||
    String(env.SUPABASE_URL || "").includes(PROD_REF)
  ) {
    throw new Error("ABORT: Non-DEV Supabase target detected.");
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
  };
}

export async function runCleanup(sb, registry, bpaBaselineCount) {
  const errors = [];

  const delByIds = async (table, ids) => {
    if (!ids.length) return;
    const res = await sb.from(table).delete().in("id", ids);
    if (res.error) errors.push(`${table} delete failed: ${res.error.message}`);
  };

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

  // Verify 0 tracked rows remain
  const verifyZeroByIds = async (table, col, ids) => {
    if (!ids.length) return;
    const res = await sb.from(table).select(col, { count: "exact", head: true }).in(col, ids);
    if (res.error) {
      errors.push(`${table} verify failed: ${res.error.message}`);
    } else if ((res.count ?? 0) !== 0) {
      errors.push(`${table} cleanup incomplete: ${res.count} tracked rows remain`);
    }
  };

  await verifyZeroByIds("booking_room_assignments", "id", registry.bookingRoomAssignments);
  await verifyZeroByIds("booking_items", "id", registry.bookingItems);
  await verifyZeroByIds("bookings", "id", registry.bookings);
  await verifyZeroByIds("customers", "id", registry.customers);
  await verifyZeroByIds("rooms", "id", registry.rooms);
  await verifyZeroByIds("properties", "id", registry.properties);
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

  if (bpaBaselineCount != null) {
    const bpaAfter = await sb.from("booking_payment_activities").select("id", { count: "exact", head: true });
    if (bpaAfter.error) {
      errors.push(`booking_payment_activities verify failed: ${bpaAfter.error.message}`);
    } else if (bpaAfter.count !== bpaBaselineCount) {
      errors.push(
        `booking_payment_activities count changed: baseline=${bpaBaselineCount}, after=${bpaAfter.count}`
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
    bookings: [],
    bookingItems: [],
    bookingRoomAssignments: [],
    customers: [],
    rooms: [],
    properties: [],
  };

  const bpaBeforeRes = await sb.from("booking_payment_activities").select("id", { count: "exact", head: true });
  if (bpaBeforeRes.error) throw new Error(`Pre-check failed: ${bpaBeforeRes.error.message}`);
  const bpaBaselineCount = bpaBeforeRes.count ?? 0;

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
        { id: spec.prop1Id, code: `Q1${runId.slice(-3)}`, name: spec.prop1Name },
        { id: spec.prop2Id, code: `Q2${runId.slice(-3)}`, name: spec.prop2Name },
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
            advance_paid: 1000,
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
            advance_paid: 500,
            user_id: uid,
          },
        ])
        .select("id,guest_name"),
      "bookings.insert"
    );
    for (const b of bkRows) registry.bookings.push(b.id);
    const bk1 = bkRows.find((b) => b.guest_name === spec.booking1Guest);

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

    const browser = await chromium.launch({ headless: true });
    try {
      for (const vp of viewports) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await context.newPage();
        const consoleErrors = [];
        const httpFailures = [];

        page.on("pageerror", (e) => consoleErrors.push(e.message));
        page.on("console", (m) => {
          if (m.type() === "error") consoleErrors.push(m.text());
        });
        page.on("requestfailed", (req) => {
          httpFailures.push(`REQUEST_FAILED ${req.method()} ${req.url()}: ${req.failure()?.errorText || "unknown"}`);
        });
        page.on("response", (res) => {
          if (res.status() >= 400 && !res.url().includes("favicon.ico")) {
            httpFailures.push(`HTTP_${res.status()} ${res.url()}`);
          }
        });

        const loginNav = await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
        if (!loginNav || !loginNav.ok()) {
          throw new Error(`Failed to load /login (${vp.name}): status=${loginNav?.status()}`);
        }
        await page.fill('input[type="email"], input[name="email"]', spec.qaEmail);
        await page.fill('input[type="password"]', qaPassword);
        await page.click('button[type="submit"]');
        await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 15000 });
        await page.waitForLoadState("networkidle");

        const routeChecks = [
          {
            route: "/house-view",
            assertRendered: async () => {
              const text = await page.locator("body").innerText();
              if (!text.includes(spec.room1Number) && !text.includes("House View")) {
                throw new Error(`/house-view missing expected content on ${vp.name}`);
              }
            },
          },
          {
            route: `/bookings/${bk1.id}`,
            assertRendered: async () => {
              await page.getByText(spec.booking1Guest).first().waitFor({ timeout: 10000 });
            },
          },
          {
            route: "/dues",
            assertRendered: async () => {
              await page.getByText(spec.booking2Guest).first().waitFor({ timeout: 10000 });
            },
          },
        ];

        for (const rc of routeChecks) {
          const navRes = await page.goto(`${BASE_URL}${rc.route}`, { waitUntil: "networkidle" });
          if (!navRes || !navRes.ok()) {
            throw new Error(`Navigation failed for ${rc.route} (${vp.name}): status=${navRes?.status()}`);
          }
          await rc.assertRendered();
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth + 2
          );
          const slug = rc.route.replaceAll("/", "_").replace(/^_/, "");
          const shot = path.join(ARTIFACT_DIR, `${vp.name}_${slug}.png`);
          await page.screenshot({ path: shot, fullPage: true });
          results.push({
            viewport: vp.name,
            route: rc.route,
            overflow,
            consoleErrorCount: consoleErrors.length,
            httpFailureCount: httpFailures.length,
            screenshot: path.basename(shot),
          });
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }

    fs.writeFileSync(path.join(ARTIFACT_DIR, "uat_results.json"), JSON.stringify(results, null, 2));
    console.log("Browser UAT results:", JSON.stringify(results, null, 2));
    const failed = results.filter((r) => r.overflow || r.consoleErrorCount > 0 || r.httpFailureCount > 0);
    if (failed.length > 0) {
      throw new Error(`Browser UAT failed checks: ${JSON.stringify(failed)}`);
    }
  } catch (err) {
    mainError = err;
  } finally {
    try {
      await runCleanup(sb, registry, bpaBaselineCount);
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
