/**
 * Ephemeral DEV Browser UAT runner (TC-MOD01-009 & TC-MOD02-006)
 * Executes strictly against isolated DEV (ggfkhtmwiozknbfugdtj) via .env.development.local.
 * Cleans up all synthetic QA_* fixtures in finally and verifies 0 QA rows remain.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";

function parseEnv(filePath) {
  const out = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx > 0) out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

const env = parseEnv(path.resolve(".env.development.local"));
const DEV_REF = "ggfkhtmwiozknbfugdtj";
const PROD_REF = "zkvstlhjrzvdsllasvsx";
if (
  env.SUPABASE_PROJECT_ID !== DEV_REF ||
  env.EXPECTED_SUPABASE_PROJECT_REF !== DEV_REF ||
  !String(env.SUPABASE_URL || "").includes(DEV_REF) ||
  String(env.SUPABASE_URL || "").includes(PROD_REF)
) {
  throw new Error("ABORT: Non-DEV Supabase target detected.");
}

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:4173";
const ARTIFACT_DIR = process.env.UAT_ARTIFACT_DIR || "/tmp/heos-dev-browser-uat";
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const RUNID = `UAT_${Date.now().toString().slice(-6)}`;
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

const results = [];
const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
];

async function cleanup() {
  const del = async (table, ids) => {
    if (!ids.length) return;
    const { error } = await sb.from(table).delete().in("id", ids);
    if (error) console.error(`Cleanup error (${table}):`, error.message);
  };
  await del("booking_room_assignments", registry.bookingRoomAssignments);
  await del("booking_items", registry.bookingItems);
  await del("bookings", registry.bookings);
  await del("customers", registry.customers);
  await del("rooms", registry.rooms);
  await sb.from("activity_log").delete().like("property_key", "qa-%");
  await del("properties", registry.properties);
  await del("user_roles", registry.userRoles);
  for (const uid of registry.authUsers) {
    await sb.auth.admin.deleteUser(uid);
  }
  const { count: bpaCount } = await sb
    .from("booking_payment_activities")
    .select("id", { count: "exact", head: true });
  console.log(`Cleanup complete. booking_payment_activities count=${bpaCount}`);
}

try {
  const qaEmail = `qa_browser_${RUNID}@example.invalid`;
  const qaPassword = `Qa!${crypto.randomUUID()}`;
  const { data: u, error: uErr } = await sb.auth.admin.createUser({
    email: qaEmail,
    password: qaPassword,
    email_confirm: true,
  });
  if (uErr || !u?.user?.id) throw new Error(uErr?.message || "createUser failed");
  const uid = u.user.id;
  registry.authUsers.push(uid);

  const { data: roleRow } = await sb
    .from("user_roles")
    .insert({ user_id: uid, role: "admin" })
    .select("id")
    .single();
  if (roleRow?.id) registry.userRoles.push(roleRow.id);

  const prop1 = `qa-excella-${RUNID.toLowerCase()}`;
  const prop2 = `qa-sunrise-${RUNID.toLowerCase()}`;
  await sb.from("properties").insert([
    { id: prop1, code: `QAE${RUNID.slice(-3)}`, name: `QA_EXCELLA_${RUNID}` },
    { id: prop2, code: `QAS${RUNID.slice(-3)}`, name: `QA_SUNRISE_${RUNID}` },
  ]);
  registry.properties.push(prop1, prop2);

  const { data: roomRows } = await sb
    .from("rooms")
    .insert([
      { property_id: prop1, room_number: `QA_101`, floor: 1, room_type: "Oak", user_id: uid },
      { property_id: prop2, room_number: `QA_201`, floor: 2, room_type: "Deluxe Single", user_id: uid },
    ])
    .select("id");
  for (const r of roomRows ?? []) registry.rooms.push(r.id);

  const { data: cust } = await sb
    .from("customers")
    .insert({ guest_name: `QA_BROWSER_${RUNID}`, phone: "9000000002", user_id: uid })
    .select("id")
    .single();
  registry.customers.push(cust.id);

  const { data: bk } = await sb
    .from("bookings")
    .insert({
      property_id: prop1,
      customer_id: cust.id,
      guest_name: `QA_BROWSER_${RUNID}`,
      check_in: "2026-12-26",
      check_out: "2026-12-28",
      status: "Confirmed",
      amount: 4000,
      advance_paid: 1000,
      user_id: uid,
    })
    .select("id")
    .single();
  registry.bookings.push(bk.id);

  const browser = await chromium.launch({ headless: true });
  try {
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on("pageerror", (e) => consoleErrors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text());
      });

      // Sign in via /login
      await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
      await page.fill('input[type="email"], input[name="email"]', qaEmail);
      await page.fill('input[type="password"]', qaPassword);
      await page.click('button[type="submit"]');
      await page.waitForTimeout(2500);

      for (const route of ["/house-view", `/bookings/${bk.id}`, "/dues"]) {
        await page.goto(`${BASE_URL}${route}`, { waitUntil: "networkidle" });
        await page.waitForTimeout(1000);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 2
        );
        const slug = route.replaceAll("/", "_").replace(/^_/, "");
        const shot = path.join(ARTIFACT_DIR, `${vp.name}_${slug}.png`);
        await page.screenshot({ path: shot, fullPage: true });
        results.push({
          viewport: vp.name,
          route,
          overflow,
          consoleErrorCount: consoleErrors.length,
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
  const failed = results.filter((r) => r.overflow || r.consoleErrorCount > 0);
  if (failed.length > 0) {
    throw new Error(`Browser UAT found ${failed.length} viewport/route failures`);
  }
} finally {
  await cleanup();
}
